"""Invented ESPP fixtures for the 2026-12-06 policy tests. The repo is public: the ticker,
quote and closes here are made up, never the user's."""

from datetime import UTC, date, datetime
from decimal import Decimal

from app.models import AppSetting, LatestPrice, PriceHistory, Security
from app.services import clock

TICKER = "ACME"


async def seed_acme(db, quote: str | None = "61.2000", closes: dict[str, str] | None = None):
    """app_settings['espp_ticker'] -> securities -> latest_prices, plus the stored daily
    closes (price_history) the policy checks read. `quote=None` stores no quote."""
    db.add(AppSetting(key="espp_ticker", value={"value": TICKER}))
    security = Security(ticker=TICKER, name="Acme Corp", holding_type="stock")
    db.add(security)
    await db.flush()
    if quote is not None:
        db.add(
            LatestPrice(
                security_id=security.id,
                price=Decimal(quote),
                quoted_at=datetime(2031, 12, 5, 21, 0, tzinfo=UTC),
                source="yfinance",
            )
        )
    for day, close in (closes or {}).items():
        db.add(
            PriceHistory(
                security_id=security.id, price_date=date.fromisoformat(day), close=Decimal(close)
            )
        )
    await db.commit()
    return security


def pin_today(monkeypatch, day: date) -> None:
    """The product clock, pinned: services/clock.py is the one reader of the day."""
    monkeypatch.setattr(clock, "product_today", lambda: day)
