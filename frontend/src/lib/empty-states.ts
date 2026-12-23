/**
 * desktop-first-run D9: the stages' empty states. Each is one `hud-state` with a heading, one
 * sentence and one primary action, showing a missing prerequisite's action first. An empty state
 * shows only when the stage's own data is truly empty: never over real data, and never when the
 * data that would say so failed to load (an unknown answer is not "empty").
 */

/** The parts of `GET /api/profile/doc` that make a profile non-empty. */
export interface ProfileCounts {
  experience?: readonly unknown[];
  education?: readonly unknown[];
  skills?: readonly unknown[];
  projects?: readonly unknown[];
}

/**
 * Empty: no role, school, skill group or project. A profile with only a name and headline is
 * still empty (a resume would have nothing to pick from). Not a profile document (a failed or
 * odd answer): false, so the warning never shows on a guess.
 */
export function profileIsEmpty(doc: ProfileCounts | null | undefined): boolean {
  if (!doc || typeof doc !== 'object') return false;
  const lists = [doc.experience, doc.education, doc.skills, doc.projects];
  if (!lists.every(Array.isArray)) return false;
  return lists.every((l) => (l as readonly unknown[]).length === 0);
}

export const EMPTY = {
  profile: {
    heading: 'Your profile is empty',
    message: 'Resumes are built from your profile. Add your experience first.',
    cta: 'Complete your profile',
    href: '#settings-profile',
  },
  jobs: {
    heading: 'Find your next job',
    message: 'Search above, or build your job index to search every company board at once.',
    build: 'Build index',
  },
  inbox: {
    heading: 'Gmail is not connected',
    message: 'Connect Gmail to see replies and application emails here.',
    cta: 'Connect Gmail',
    href: '#settings-connections-gmail',
  },
  letters: {
    heading: 'No letters yet',
    message: 'Add a recommender, then draft a letter for them to edit and sign.',
    cta: 'Add recommender',
  },
  assistant: {
    heading: 'AI is off',
    message: 'The assistant needs AI. Editing by hand works without it.',
    cta: 'Turn on AI',
  },
  outreach: {
    heading: 'Build a resume first',
    message: 'Emails attach a tailored resume.',
    tip: 'Contacts and emails belong to a tailored resume, so the email can attach it. Build one first. The Outreach tutorial (Learn this, above) works without a resume: it uses demo data and sends nothing.',
    cta: 'Build a resume',
  },
} as const;
