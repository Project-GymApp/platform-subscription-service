export type Actor =
  | { readonly type: 'STAFF'; readonly staffId: string }
  | { readonly type: 'OPERATOR'; readonly operatorId: string | null }
  | { readonly type: 'SIGNUP' };
