// Role adapter, not an authentication boundary.
export const developer=engine=>Object.freeze({start:card=>engine.act("Developer","start",card),submit:card=>engine.act("Developer","submit",card)});
