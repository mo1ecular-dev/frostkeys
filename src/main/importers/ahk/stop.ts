/** Ends reading a script, with a message for the person. Macros found so far are kept. */
export class ImportStop extends Error {}

export const tooLarge = (): ImportStop => new ImportStop('The script is too large to add completely.');
