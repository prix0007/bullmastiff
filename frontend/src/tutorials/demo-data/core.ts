/**
 * Demo data shared by every tutorial (design D9): the labels that mark demo content. Fictional
 * people and addresses for the other areas go in their own file (demo-data/<area>.ts), always on
 * the reserved example domains (example.com, example.test, *.example).
 */
export const DEMO_LABEL = 'Tutorial';
export const DEMO_BANNER = 'Tutorial · demo data. Nothing you do here is saved, sent or built for real.';
/** A fictional contact, for the tutorials that show one (T2c uses it). */
export const DEMO_CONTACT = { name: 'Sam Example', email: 'sam@demo.example.com', company: 'Demo Co' } as const;
