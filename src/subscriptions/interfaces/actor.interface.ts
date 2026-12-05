/** Who made a change, as the history records it. */
export type Actor =
  | { readonly type: 'STAFF'; readonly staffId: string }
  | { readonly type: 'OPERATOR' }
  | { readonly type: 'SIGNUP' };
