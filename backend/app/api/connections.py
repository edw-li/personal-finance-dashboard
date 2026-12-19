"""Account connections over HTTP (2026-12-17 account connections spec §10).

Every route sits behind the session. Errors are `{"detail": "<sentence>"}`, or
`{"detail": {"code", "message"}}` where the Connections page acts on a code: the provider not set
up, the Plaid lifetime limit, a second login at one institution, a read already running, and a
provider's own failure (502 `provider_unavailable` when it could not be reached, 502
`provider_error` when it refused). A provider's failure reaches the reader only as the
client's reader-safe sentence (ProviderError.message); anything unexpected becomes a fixed
sentence and is logged by its class name only, because an exception's own text can quote a
token or a request (§5.3).

Not change-logged (tests/test_changelog_pin.py lists the money-bearing routers): logins,
mappings and rules are this server's settings, kept in tables the export leaves out, not book
data an Undo would restore. The only book writes they lead to, the automatic month record,
go through the recorder's own ChangeBatch. A Portfolio link's save writes ledger rows too
(2026-12-18 portfolio positions spec §7.2); its way back is the link's own removal with its
rows restored (§7.4), not the Activity card.
"""

import asyncio
import hashlib
import logging
from collections import OrderedDict
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.config import settings
from app.database import get_db
from app.models import Connection, ConnectionAccount, ConnectionSplitMember, Person, User
from app.rate_limit import limiter
from app.schemas.connections import (
    AccountMappingIn,
    AccountRuleIn,
    AccountRuleOut,
    ConnectionAccountOut,
    ConnectionOut,
    ConnectionPatchIn,
    ConnectionsAttentionOut,
    ConnectionSettingsIn,
    ConnectionSettingsOut,
    ConnectionsOverviewOut,
    HoldingsOut,
    LinkTokenIn,
    LinkTokenOut,
    MonthProposalOut,
    PlaidExchangeIn,
    PortfolioLinkIn,
    PortfolioLinkPreviewOut,
    ProposalRowOut,
    ProposalSummaryOut,
    ReconcileOut,
    SnaptradePortalIn,
    SnaptradePortalOut,
    SnaptradeReconcileIn,
    SyncRunOut,
)
from app.services import clock
from app.services.connections import factory, mapping, position_link, sync, transactions
from app.services.connections.attention import attention_sentences
from app.services.connections.crypto import SecretUnreadable, decrypt, encrypt
from app.services.connections.holding_preview import holdings_preview
from app.services.connections.keys import PLAID_ITEM_LIMIT
from app.services.connections.overview import (
    account_out,
    connection_out,
    listed_connections,
    load_overview,
    plaid_items_used,
)
from app.services.connections.proposal import window_end
from app.services.connections.providers.base import (
    ProviderError,
    ProviderUnavailable,
    ReconnectRequired,
)
from app.services.connections.providers.plaid import PlaidClient
from app.services.connections.providers.snaptrade import UNREACHABLE as SNAPTRADE_UNREACHABLE
from app.services.connections.providers.snaptrade import SnapTradeClient
from app.services.connections.runs import (
    read_auto_record,
    read_auto_record_spending,
    write_auto_record,
    write_auto_record_spending,
)
from app.services.connections.store import load_month_proposal

logger = logging.getLogger(__name__)

router = APIRouter(
    prefix="/connections", tags=["connections"], dependencies=[Depends(get_current_user)]
)

# A manual read asks every provider about every login: a handful a minute is plenty for a
# reader, and keeps a stuck button from hammering two rate-limited services.
SYNC_LIMIT = "6/minute"

UNEXPECTED = "The provider could not be asked because of an unexpected error; try again."
NOT_SET_UP = {
    "plaid": ("plaid_not_configured", "Plaid is not set up on this server."),
    "snaptrade": ("snaptrade_not_configured", "SnapTrade is not set up on this server."),
}
LIMIT_REACHED = f"All {PLAID_ITEM_LIMIT} lifetime Plaid logins are used."
BUSY = str(sync.SyncBusy())
UNKNOWN_LOGIN = "There is no such login."
UNKNOWN_ACCOUNT = "There is no such linked account."
FOREIGN_RETURN = "The return address must be on this dashboard's own address."
UNREADABLE_TOKEN = (
    "The stored credential cannot be read: the server's key changed. Remove this login and "
    "link it again."
)
PLACEHOLDER_INSTITUTION = "Unknown institution"  # sync.PLACEHOLDER_NAMES: the first read names it

# The exchange can be repeated (§10.2): the browser offers to save again when the save failed
# after a successful sign-in, and a second sign-in could spend a second lifetime login. So the
# last few exchanges are remembered, in memory only and by SHA-256: the public token itself is
# never kept, and a restart forgets them all (by then the browser has long moved on).
RECENT_EXCHANGES_KEEP = 16
RECENT_EXCHANGES: OrderedDict[str, int] = OrderedDict()
# One exchange at a time. A repeat that arrives while the first is still in flight waits for it
# and is then answered from RECENT_EXCHANGES, rather than handing Plaid the same public token
# twice: Plaid refuses the second, and the browser would be told a saved sign-in was not saved.
_EXCHANGE_LOCK = asyncio.Lock()
# Between Plaid's answer and the commit, the access token exists nowhere else, and Plaid has
# already counted the login. Should the save fail, a repeat of the request finds the token here
# (encrypted, keyed by the public token's SHA-256) and saves it without asking Plaid again,
# which would refuse: a public token is exchanged once. Memory only, and a handful at most.
PENDING_SAVES: OrderedDict[str, tuple[str, str]] = OrderedDict()

# Ids are 32-bit in the database: a larger one in a path is no login, not a server error.
RowId = Annotated[int, Path(ge=1, le=2_147_483_647)]
# The months a proposal can be asked for: far outside what the books hold either way.
MONTH_MIN, MONTH_MAX = date(2000, 1, 1), date(2200, 1, 1)
STILL_LISTED = "SnapTrade still lists this connection; it was not removed. Try again."


def _digest(public_token: str) -> str:
    return hashlib.sha256(public_token.encode()).hexdigest()


def remember_exchange(public_token: str, connection_id: int) -> None:
    RECENT_EXCHANGES[_digest(public_token)] = connection_id
    RECENT_EXCHANGES.move_to_end(_digest(public_token))
    while len(RECENT_EXCHANGES) > RECENT_EXCHANGES_KEEP:
        RECENT_EXCHANGES.popitem(last=False)


def recalled_exchange(public_token: str) -> int | None:
    return RECENT_EXCHANGES.get(_digest(public_token))


# ── Refusals ──────────────────────────────────────────────────────────────────────────────


def _coded(status: int, code: str, message: str, **extra: object) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **extra})


def _not_set_up(provider: str) -> HTTPException:
    return _coded(409, *NOT_SET_UP[provider])


def _provider_failure(exc: ProviderError) -> HTTPException:
    code = "provider_unavailable" if isinstance(exc, ProviderUnavailable) else "provider_error"
    return _coded(502, code, exc.message)


@asynccontextmanager
async def _asking(what: str) -> AsyncIterator[None]:
    """Around one provider call: its failure answered as §10.2 says, and logged by code or
    class name only."""
    try:
        yield
    except ProviderUnavailable as exc:
        logger.warning("%s: provider unavailable (%s)", what, exc.code)
        raise _provider_failure(exc) from None
    except ProviderError as exc:
        logger.warning("%s: provider refused (%s)", what, exc.code)
        raise _provider_failure(exc) from None
    except Exception as exc:
        logger.error("%s failed (%s)", what, type(exc).__name__)
        raise _coded(502, "provider_error", UNEXPECTED) from None


def _plaid() -> PlaidClient:
    client = factory.plaid_client()
    if client is None:
        raise _not_set_up("plaid")
    return client


def _snaptrade() -> SnapTradeClient:
    client = factory.snaptrade_client()
    if client is None:
        raise _not_set_up("snaptrade")
    return client


async def _live_login(db: AsyncSession, connection_id: int, provider: str | None = None):
    """A login that is not removed (of `provider`, when named), or 404."""
    connection = await db.get(Connection, connection_id, populate_existing=True)
    if (
        connection is None
        or connection.status == "removed"
        or (provider is not None and connection.provider != provider)
    ):
        raise HTTPException(status_code=404, detail=UNKNOWN_LOGIN)
    return connection


async def _require_person(db: AsyncSession, person_id: int | None) -> None:
    if person_id is not None and await db.get(Person, person_id) is None:
        raise HTTPException(status_code=422, detail=f"There is no household member {person_id}.")


async def _require_a_free_slot(db: AsyncSession, plaid: PlaidClient) -> None:
    """The Trial's lifetime limit, counted over every production login ever made here. The
    sandbox has no limit."""
    if plaid.environment == "production" and await plaid_items_used(db) >= PLAID_ITEM_LIMIT:
        raise _coded(409, "plaid_limit_reached", LIMIT_REACHED)


def _other_environment(connection: Connection, plaid: PlaidClient) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail=(
            f"This login was made in the Plaid {connection.environment} environment; this "
            f"server uses {plaid.environment}."
        ),
    )


def _origin(url: str) -> tuple[str, str, int] | None:
    """(scheme, host, port) of an http(s) URL, the default port filled in; None otherwise.

    None as well for anything a browser could read differently from urlsplit, since the
    address is handed on to SnapTrade and followed by the reader's browser: a backslash (a
    browser treats it as a slash, so `https://elsewhere\\@own-host/` goes elsewhere), a user
    or password before the host, a space or control character anywhere, and port 0."""
    if any(ch == "\\" or ch.isspace() or not ch.isprintable() for ch in url):
        return None
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return None
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return None
    if "@" in parts.netloc or port == 0:
        return None
    return parts.scheme, parts.hostname.lower(), port or (443 if parts.scheme == "https" else 80)


def _own_origin(url: str) -> bool:
    """Whether `url` is on one of this server's own origins: the portal sends the reader back
    there, and an address anywhere else would make this server an open redirect."""
    origin = _origin(url)
    if origin is None:
        return False
    own = [settings.public_url, *settings.cors_origin_list]
    return any(origin == _origin(candidate.strip()) for candidate in own if candidate)


# ── The overview and the month ────────────────────────────────────────────────────────────


@router.get("", response_model=ConnectionsOverviewOut)
async def get_connections(db: AsyncSession = Depends(get_db)) -> ConnectionsOverviewOut:
    return await load_overview(db)


@router.get("/attention", response_model=ConnectionsAttentionOut)
async def get_attention(db: AsyncSession = Depends(get_db)) -> ConnectionsAttentionOut:
    """How many things on the Connections page need the reader: the count the sidebar shows
    beside the page, from every other page. The overview's `attention` is the same list."""
    return ConnectionsAttentionOut(count=len(await attention_sentences(db, now=datetime.now(UTC))))


@router.get("/months/{month}", response_model=MonthProposalOut)
async def get_month_proposal(month: date, db: AsyncSession = Depends(get_db)) -> MonthProposalOut:
    """What the job would record for `month`, and where each figure comes from (§10.4).
    Read-only: the wizard asks it after its own load."""
    if not MONTH_MIN <= month <= MONTH_MAX:
        raise HTTPException(status_code=422, detail="That month is outside the dashboard's range.")
    proposal = await load_month_proposal(db, month)
    stored = proposal.stored
    return MonthProposalOut(
        month=month,
        active=proposal.active,
        # Still the job's record: its balances exist and nobody has saved the month since.
        # After an undo, or the reader's own save, the month is theirs and is not called so.
        recorded_automatically=(
            proposal.recorded is not None
            and stored is not None
            and proposal.recorded.reader_saved_at is None
        ),
        window_end=window_end(month),
        rows=[
            ProposalRowOut(
                account_id=row.account_id,
                source=row.source,
                value=row.value,
                reading_date=row.reading_date,
                label=row.label,
                note=row.note,
                stored=None if stored is None else stored.get(row.account_id),
            )
            for row in proposal.rows
        ],
        summary=ProposalSummaryOut(**proposal.summary),
    )


# ── Plaid ─────────────────────────────────────────────────────────────────────────────────


@router.post("/plaid/link-token", response_model=LinkTokenOut)
async def plaid_link_token(body: LinkTokenIn, db: AsyncSession = Depends(get_db)) -> LinkTokenOut:
    plaid = _plaid()
    access_token = None
    if body.mode == "update":
        # Signing an existing login in again: no slot is spent and nothing is exchanged after.
        if body.connection_id is None:
            raise HTTPException(status_code=422, detail="Name the login to reconnect.")
        connection = await _live_login(db, body.connection_id, "plaid")
        if connection.environment != plaid.environment:
            raise _other_environment(connection, plaid)
        try:
            if connection.secret is None:
                raise SecretUnreadable()
            access_token = decrypt(connection.secret)
        except SecretUnreadable:
            raise HTTPException(status_code=409, detail=UNREADABLE_TOKEN) from None
    else:
        await _require_a_free_slot(db, plaid)
    async with _asking("Plaid link token"):
        link_token, expiration = await plaid.create_link_token(body.mode, access_token=access_token)
    return LinkTokenOut(link_token=link_token, expiration=expiration)


@router.post("/plaid/exchange", response_model=ConnectionOut, status_code=201)
async def plaid_exchange(
    body: PlaidExchangeIn, db: AsyncSession = Depends(get_db)
) -> ConnectionOut:
    """Save a new Plaid login, then read it. Plaid counts a login when its access token is
    made, so from that moment the token must not be lost: it is held (encrypted) until the
    commit succeeds, and it is committed before anything else is asked of Plaid (§10.2)."""
    plaid = _plaid()
    await _require_person(db, body.person_id)

    async with _EXCHANGE_LOCK:
        recalled = recalled_exchange(body.public_token)
        if recalled is not None:
            earlier = await db.get(Connection, recalled, populate_existing=True)
            if earlier is not None and earlier.status != "removed":
                return await connection_out(db, recalled)

        # Before the exchange, so declining the question creates no access token at all.
        if body.institution_id and not body.confirm_duplicate:
            existing = (
                await db.execute(
                    select(Connection)
                    .where(
                        Connection.provider == "plaid",
                        Connection.environment == plaid.environment,
                        Connection.status != "removed",
                        Connection.institution_id == body.institution_id,
                    )
                    .order_by(Connection.id)
                    .limit(1)
                )
            ).scalar_one_or_none()
            if existing is not None:
                raise _coded(
                    409,
                    "duplicate_institution",
                    f"You already have a login at {existing.institution_name}.",
                    connection_id=existing.id,
                )
        await _require_a_free_slot(db, plaid)

        digest = _digest(body.public_token)
        held = PENDING_SAVES.get(digest)
        if held is None:
            async with _asking("Plaid exchange"):
                access_token, item_id = await plaid.exchange(body.public_token)
            held = (encrypt(access_token), item_id)
            PENDING_SAVES[digest] = held
            while len(PENDING_SAVES) > RECENT_EXCHANGES_KEEP:
                PENDING_SAVES.popitem(last=False)
        connection_id = await _save_login(db, plaid, body, *held)
        PENDING_SAVES.pop(digest, None)
        remember_exchange(body.public_token, connection_id)

    # The first read. Whatever happens to it, the login is saved and the answer is 201. It
    # waits for a read already running rather than racing it.
    async with sync.exclusive(wait=True):
        connection = await db.get(Connection, connection_id, populate_existing=True)
        assert connection is not None
        entry = await sync.sync_one(
            db, connection, today=clock.product_today(), now=datetime.now(UTC)
        )
        connection = await db.get(Connection, connection_id, populate_existing=True)
        assert connection is not None
        if not entry["ok"] and connection.status == "active":
            # An unreachable provider leaves a login's status alone in the daily read; a login
            # never read once has no good status to keep, so it says why it has no figures yet.
            connection.status = "error"
            connection.status_detail = entry["error"]
            await db.commit()
    return await connection_out(db, connection_id)


async def _save_login(
    db: AsyncSession, plaid: PlaidClient, body: PlaidExchangeIn, secret: str, item_id: str
) -> int:
    """Commit the login for `item_id` with its encrypted access token; its id."""
    connection = (
        await db.execute(
            select(Connection).where(
                Connection.provider == "plaid",
                Connection.environment == plaid.environment,
                Connection.external_id == item_id[:120],
            )
        )
    ).scalar_one_or_none()
    if connection is None:
        connection = Connection(
            provider="plaid", environment=plaid.environment, external_id=item_id[:120]
        )
        db.add(connection)
    connection.institution_id = None if body.institution_id is None else body.institution_id[:80]
    connection.institution_name = (body.institution_name or PLACEHOLDER_INSTITUTION)[:120]
    connection.person_id = body.person_id
    connection.status = "active"
    connection.status_detail = None
    connection.removed_at = None
    connection.secret = secret
    await db.commit()
    return connection.id


# ── SnapTrade ─────────────────────────────────────────────────────────────────────────────


@router.post("/snaptrade/portal", response_model=SnaptradePortalOut)
async def snaptrade_portal(
    body: SnaptradePortalIn, db: AsyncSession = Depends(get_db)
) -> SnaptradePortalOut:
    client = _snaptrade()
    if not _own_origin(body.return_url):
        raise HTTPException(status_code=422, detail=FOREIGN_RETURN)
    reconnect = None
    if body.connection_id is not None:
        reconnect = (await _live_login(db, body.connection_id, "snaptrade")).external_id
    async with _asking("SnapTrade portal"):
        url = await client.portal_url(body.return_url, reconnect=reconnect)
    return SnaptradePortalOut(redirect_uri=url)


@router.post("/snaptrade/reconcile", response_model=ReconcileOut)
async def snaptrade_reconcile(
    body: SnaptradeReconcileIn | None = None, db: AsyncSession = Depends(get_db)
) -> ReconcileOut:
    """Read SnapTrade's logins now and apply them, the daily read's own SnapTrade step. It
    holds the read lock: run beside a daily read, the two would each create the same new
    login.

    Back from the portal, the page hands over the connection the portal named. A sign-in with
    credentials SnapTrade already holds ends at that login again and makes no new one, so
    nothing arrives: `already_linked` says which of the reader's logins it was."""
    client = _snaptrade()
    known_query = select(Connection.id).where(Connection.provider == "snaptrade")
    before = set((await db.execute(known_query)).scalars())
    try:
        async with sync.exclusive():
            _, error = await sync.sync_snaptrade(
                db, client, today=clock.product_today(), now=datetime.now(UTC)
            )
    except sync.SyncBusy:
        raise _coded(409, "sync_busy", BUSY) from None
    if error is not None:
        # The listing's failure was recorded on each known login; the reader hears it once.
        code = "provider_unavailable" if error == SNAPTRADE_UNREACHABLE else "provider_error"
        raise _coded(502, code, error)
    after = set((await db.execute(known_query)).scalars())
    named = None
    if body is not None and body.connection_id:
        named = await db.scalar(
            select(Connection.id).where(
                Connection.provider == "snaptrade",
                Connection.external_id == body.connection_id,
                Connection.status != "removed",
            )
        )
    return ReconcileOut(
        added=len(after - before),
        # One this read added is new to the reader, not a login they already had.
        already_linked=named if named in before else None,
        connections=await listed_connections(db, provider="snaptrade"),
    )


# ── One login ─────────────────────────────────────────────────────────────────────────────


@router.post("/{connection_id}/refresh", response_model=ConnectionOut)
async def refresh_connection(
    connection_id: RowId, db: AsyncSession = Depends(get_db)
) -> ConnectionOut:
    """Read one login now (after a reconnect). A login that still needs signing in is no
    failure: it is answered as it is, `needs_reconnect`. A Plaid login's transactions feed is
    re-armed first."""
    connection = await _live_login(db, connection_id)
    if connection.provider == "plaid":
        plaid = _plaid()
        if connection.environment != plaid.environment:
            raise _other_environment(connection, plaid)
    else:
        _snaptrade()
    # Under the read lock, waiting its turn: beside a daily read the two would each insert the
    # login's new accounts, and beside a removal this read would bring the login back.
    async with sync.exclusive(wait=True):
        connection = await _live_login(db, connection_id)
        if connection.provider == "plaid":
            # A reconnect is when a login set aside as not sharing transactions is asked
            # again (spending-from-transactions spec §5.2): re-armed before the read, so this
            # read asks it, and kept armed whatever the read then finds.
            await transactions.rearm_feed(db, connection_id)
            await db.commit()
        entry = await sync.sync_one(
            db, connection, today=clock.product_today(), now=datetime.now(UTC)
        )
    connection = await db.get(Connection, connection_id, populate_existing=True)
    assert connection is not None
    # The sync stores the reader's sentence on the login when the provider refused it or asked
    # for a sign-in, and leaves the login alone when the provider could not be reached.
    said = connection.status_detail == entry["error"]
    if entry["ok"] or (connection.status == "needs_reconnect" and said):
        return await connection_out(db, connection_id)
    code = "provider_error" if connection.status == "error" and said else "provider_unavailable"
    raise _coded(502, code, entry["error"])


@router.patch("/{connection_id}", response_model=ConnectionOut)
async def patch_connection(
    connection_id: RowId, body: ConnectionPatchIn, db: AsyncSession = Depends(get_db)
) -> ConnectionOut:
    connection = await _live_login(db, connection_id)
    await _require_person(db, body.person_id)
    connection.person_id = body.person_id
    await db.commit()
    return await connection_out(db, connection_id)


async def _drop_at_provider(connection: Connection) -> None:
    """Ask the provider to forget the login. Returns when it is gone there (or cannot be asked
    and never will be); raises when it may still be there and asking again could succeed."""
    if connection.provider == "plaid":
        plaid = _plaid()
        if connection.environment != plaid.environment:
            # This server cannot reach the other environment; the row is still the record.
            return
        try:
            token = decrypt(connection.secret) if connection.secret is not None else None
        except SecretUnreadable:
            token = None
        if token is None:
            # Nothing can be asked with a token that does not decrypt (README: changing
            # SECRET_KEY without CONNECTIONS_KEY): the login is removed here only.
            logger.warning("connection %s: removed without asking Plaid", connection.id)
            return
        async with _asking("Plaid remove"):
            try:
                await plaid.remove(token)
            except ReconnectRequired as exc:
                # Already gone, or the token no longer valid: Plaid holds nothing to drop.
                logger.info("connection %s: Plaid already dropped it (%s)", connection.id, exc.code)
        return
    client = _snaptrade()
    async with _asking("SnapTrade remove"):
        try:
            await client.remove(connection.external_id)
        except ProviderError as exc:
            if isinstance(exc, ProviderUnavailable) or exc.status != 404:
                raise
            # A 404 means "already gone" only if SnapTrade's own list agrees. Any wrong path
            # answers 404 too, and the row would be marked removed (and hidden for good) while
            # the connection lived on at SnapTrade.
            listed = {login.external_id for login in await client.logins()}
            if connection.external_id in listed:
                raise ProviderError("still_listed", STILL_LISTED) from None
            logger.info("connection %s: SnapTrade already dropped it", connection.id)


async def _mark_removed(db: AsyncSession, connection: Connection) -> None:
    """Keep the row as the record that a slot was spent; forget the token and what its
    accounts filled."""
    rows = select(ConnectionAccount.id).where(ConnectionAccount.connection_id == connection.id)
    await db.execute(
        delete(ConnectionSplitMember).where(ConnectionSplitMember.connection_account_id.in_(rows))
    )
    await db.execute(
        update(ConnectionAccount)
        .where(ConnectionAccount.connection_id == connection.id)
        .values(
            mapping_mode="unmapped", account_id=None, holding_symbol=None, holding_less_loan=False
        )
    )
    connection.status = "removed"
    connection.status_detail = None
    connection.secret = None
    connection.removed_at = datetime.now(UTC)
    await db.commit()


@router.delete("/{connection_id}", status_code=204)
async def delete_connection(connection_id: RowId, db: AsyncSession = Depends(get_db)) -> Response:
    """Drop the login at its provider, then keep its row as `removed`. Under the read lock: a
    read that re-read the login between the two would mark it active again."""
    connection = await _live_login(db, connection_id)
    try:
        async with sync.exclusive():
            await _drop_at_provider(connection)
            # Its Portfolio links go first, their rows kept as typed rows (positions spec
            # §6.6); committed with the removal.
            await position_link.remove_login_links(db, connection.id)
            await _mark_removed(db, connection)
    except sync.SyncBusy:
        raise _coded(409, "sync_busy", BUSY) from None
    return Response(status_code=204)


# ── The read and its setting ──────────────────────────────────────────────────────────────


@router.post("/sync", response_model=SyncRunOut)
@limiter.limit(SYNC_LIMIT)
async def sync_now(
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SyncRunOut:
    """**Read balances now**: the daily read, started by hand."""
    try:
        record = await sync.run_sync(db, trigger="manual", actor=user.email)
    except sync.SyncBusy:
        raise _coded(409, "sync_busy", BUSY) from None
    return SyncRunOut.model_validate(record)


@router.put("/settings", response_model=ConnectionSettingsOut)
async def put_settings(
    body: ConnectionSettingsIn, db: AsyncSession = Depends(get_db)
) -> ConnectionSettingsOut:
    """Either switch, or both; the answer carries both as they now stand."""
    if body.auto_record is not None:
        await write_auto_record(db, body.auto_record)
    if body.auto_record_spending is not None:
        await write_auto_record_spending(db, body.auto_record_spending)
    await db.commit()
    return ConnectionSettingsOut(
        auto_record=await read_auto_record(db),
        auto_record_spending=await read_auto_record_spending(db),
    )


# ── Mapping and rules ─────────────────────────────────────────────────────────────────────


@router.put("/accounts/{connection_account_id}/mapping", response_model=ConnectionAccountOut)
async def put_mapping(
    connection_account_id: RowId, body: AccountMappingIn, db: AsyncSession = Depends(get_db)
) -> ConnectionAccountOut:
    # The service checks everything before it writes, so a refusal leaves nothing to undo.
    try:
        await mapping.set_mapping(
            db,
            connection_account_id,
            mode=body.mode,
            account_id=body.account_id,
            invert_sign=body.invert_sign,
            members=[(member.account_id, member.kind) for member in body.members or []],
            holding_symbol=body.holding_symbol,
            holding_less_loan=body.holding_less_loan,
        )
    except mapping.NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_ACCOUNT) from None
    except mapping.Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None
    await db.commit()
    return await account_out(db, connection_account_id)


@router.get("/accounts/{connection_account_id}/holdings", response_model=HoldingsOut)
async def get_holdings(
    connection_account_id: RowId, db: AsyncSession = Depends(get_db)
) -> HoldingsOut:
    """What the split-by-a-holding dialog shows (spec §8.6): the account's newest reading that
    carries holdings, divided for every symbol it holds."""
    row = await db.get(ConnectionAccount, connection_account_id)
    if row is None:
        raise HTTPException(status_code=404, detail=UNKNOWN_ACCOUNT)
    connection = await db.get(Connection, row.connection_id)
    return await holdings_preview(db, row, connection)


# ── Portfolio links (2026-12-18 portfolio positions spec §7) ──────────────────────────────


@router.post(
    "/accounts/{connection_account_id}/portfolio/preview", response_model=PortfolioLinkPreviewOut
)
async def preview_portfolio_link(
    connection_account_id: RowId, body: PortfolioLinkIn, db: AsyncSession = Depends(get_db)
) -> PortfolioLinkPreviewOut:
    """What linking the account with these choices would change today (§7.1). Writes nothing,
    so it does not wait for a read: it works from the newest stored reading."""
    try:
        return await position_link.preview(
            db, connection_account_id, body, today=clock.product_today()
        )
    except mapping.NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_ACCOUNT) from None
    except mapping.Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None


@router.put("/accounts/{connection_account_id}/portfolio", response_model=ConnectionAccountOut)
async def put_portfolio_link(
    connection_account_id: RowId, body: PortfolioLinkIn, db: AsyncSession = Depends(get_db)
) -> ConnectionAccountOut:
    """Link the account, or apply a re-review, as the same body previewed (§7.2, §7.3), in one
    transaction. Under the read lock: a read applying the link meanwhile would write its rows
    twice over."""
    try:
        async with sync.exclusive():
            await position_link.save_link(
                db,
                connection_account_id,
                body,
                today=clock.product_today(),
                now=datetime.now(UTC),
            )
            await db.commit()
    except sync.SyncBusy:
        raise _coded(409, "sync_busy", BUSY) from None
    except mapping.NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_ACCOUNT) from None
    except mapping.Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None
    except position_link.NotReady as exc:
        raise _coded(409, "not_ready", exc.message) from None
    return await account_out(db, connection_account_id)


@router.delete("/accounts/{connection_account_id}/portfolio", response_model=ConnectionAccountOut)
async def delete_portfolio_link(
    connection_account_id: RowId,
    rows: Annotated[Literal["keep", "restore"], Query()] = "keep",
    db: AsyncSession = Depends(get_db),
) -> ConnectionAccountOut:
    """Stop keeping the account's Portfolio accounts up to date (§7.4): its rows kept as typed
    rows, or the rows from before the link put back."""
    try:
        async with sync.exclusive():
            await position_link.remove_link(db, connection_account_id, rows=rows)
            await db.commit()
    except sync.SyncBusy:
        raise _coded(409, "sync_busy", BUSY) from None
    except mapping.NotFound:
        raise HTTPException(status_code=404, detail=UNKNOWN_ACCOUNT) from None
    return await account_out(db, connection_account_id)


@router.put("/rules/{account_id}", response_model=AccountRuleOut)
async def put_rule(
    account_id: RowId, body: AccountRuleIn, db: AsyncSession = Depends(get_db)
) -> AccountRuleOut:
    try:
        rule = await mapping.set_rule(db, account_id, kind=body.kind, amount=body.amount)
    except mapping.Refused as exc:
        raise HTTPException(status_code=422, detail=exc.message) from None
    out = AccountRuleOut(account_id=rule.account_id, kind=rule.kind, amount=rule.amount)
    await db.commit()
    return out


@router.delete("/rules/{account_id}", status_code=204)
async def delete_rule(account_id: RowId, db: AsyncSession = Depends(get_db)) -> Response:
    await mapping.delete_rule(db, account_id)
    await db.commit()
    return Response(status_code=204)
