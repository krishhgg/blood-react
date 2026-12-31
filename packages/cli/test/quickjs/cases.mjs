// Stands in for `node:test`: keeps the tests, so that each can run by its number.
export const cases = [];
export default (name, run) => { cases.push({ name, run }); };
