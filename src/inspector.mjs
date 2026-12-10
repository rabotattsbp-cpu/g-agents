// Evidence must be authenticated outside this pure policy engine.
export const inspector=engine=>Object.freeze({review:card=>engine.act("Inspector","review",card)});
