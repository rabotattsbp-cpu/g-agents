// Role adapter, not an authentication boundary.
export const director=engine=>Object.freeze({plan:card=>engine.act("Director","plan",card),reopen:card=>engine.act("Director","reopen",card)});
