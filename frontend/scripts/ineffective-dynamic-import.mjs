// The only modules that may be imported both statically and with import().
// Each is loaded lazily from the modules listed with it for one reason: it
// imports them back, so a static import there would make an import cycle
// (src/import-cycles.test.ts keeps those at zero). The bundle gains nothing
// from the import(), which rolldown reports as INEFFECTIVE_DYNAMIC_IMPORT;
// vite.config.ts fails the build on that warning for every other module.
//
// Adding a module here needs the owner's approval. src/ineffective-import-allowance.test.ts
// pins the list and fails when an entry no longer breaks a cycle.
export const ALLOWED_INEFFECTIVE_IMPORTS = {
  // collection -> local-cards -> sync, and sync reads the collection store.
  'store/collection.ts': ['lib/sync/local-cards.ts'],
  // The decks and cube stores save through sync, and sync reads both stores.
  'lib/sync/index.ts': ['store/decks.ts', 'store/cube.ts'],
  // play -> auth -> sync, and both sync and auth call into the play store.
  'store/play.ts': ['lib/sync/index.ts', 'store/auth.ts'],
};

/** @param {string} message a rolldown INEFFECTIVE_DYNAMIC_IMPORT message */
export function isAllowedIneffectiveImport(message) {
  const path = message.replaceAll('\\', '/');
  return Object.keys(ALLOWED_INEFFECTIVE_IMPORTS).some((file) =>
    path.includes(`src/${file} is dynamically imported`)
  );
}
