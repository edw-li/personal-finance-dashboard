// Test-only readers of JSX opening tags in source TEXT, for the fences that walk the tree
// (mounts.audit.test.ts, selectionUnits.test.tsx). Brace-depth aware, as mounts.audit's
// `openingTags` is, but this walk also reads a tag NESTED inside another one — a chart a card's
// `renderSelection` draws inside its own explain dialog.
//
// The limit (review P2 minor 10): the walk counts characters, it does not parse. A `{` or `}` inside a
// string or a comment within a tag's expressions — `hint={'a } here'}`, a `// }` note — throws the
// depth off, and a bare `>` in a quoted attribute (`title="a > b"`, depth 0) ends the tag early. The
// mounts hold none today; a fence that starts failing (or passing) oddly after such an edit is the sign.

/** Every opening tag of `<Name` in `text`, nested ones included, in source order. The name is matched
 *  whole: `<ChartCardProps` is not a `<ChartCard`. */
export function everyOpeningTag(text: string, name: string): string[] {
  const tags: string[] = []
  for (let at = text.indexOf(`<${name}`); at !== -1; at = text.indexOf(`<${name}`, at + 1)) {
    if (/[A-Za-z0-9_$]/.test(text[at + name.length + 1] ?? '')) continue
    let depth = 0
    let end = at + name.length + 1
    for (; end < text.length; end++) {
      const char = text[end]
      if (char === '{') depth++
      else if (char === '}') depth--
      else if (char === '>' && depth === 0) break
    }
    tags.push(text.slice(at, end + 1))
  }
  return tags
}

/** A tag's OWN props: its text with every `{ … }` body emptied, so a prop of a tag nested inside one
 *  of its expressions (a card in its `renderSelection`) is not read as its own. */
export function topLevelProps(tag: string): string {
  let depth = 0
  let own = ''
  for (const char of tag) {
    if (char === '{') {
      if (depth === 0) own += char
      depth++
    } else if (char === '}') {
      depth--
      if (depth === 0) own += char
    } else if (depth === 0) {
      own += char
    }
  }
  return own
}
