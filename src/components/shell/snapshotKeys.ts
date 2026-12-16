// The shell's own snapshot keys, in a module with no imports: the sidebar marks read the scope
// row's coverage from the entry chunk, and importing the key from ScopeBar would pull the whole
// row (ribbon, segmented control, owner chips) into it.

/** The scope row's `GET /coverage` answer, shared with the sidebar's Monthly update mark. The
 *  `shell` family drops it after any month, spending or balances write (client.ts). */
export const COVERAGE_SNAPSHOT = 'shell:coverage'
