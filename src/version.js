// Which release is live: https://orrery.arok.ai/version answers with this.
// Release zips are made with `git archive`, which fills in the commit below (.gitattributes: export-subst).
export const VERSION = '0.10.1';
const BAKED = '$Format:%h$';
export const COMMIT = BAKED.startsWith('$') ? 'dev' : BAKED; // 'dev': run from a checkout, not a release zip
