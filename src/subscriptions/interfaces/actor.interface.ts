/** Who made a change, as the history records it. */
export type Actor =
  | { readonly type: 'STAFF'; readonly staffId: string }
  /** Null when it is done from the server, with its credential. */
  | { readonly type: 'OPERATOR'; readonly operatorId: string | null }
  | { readonly type: 'SIGNUP' };
