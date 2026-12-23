import type { TutorialDef } from '../types';
// ---- one import line per tutorial (design D16: each area team adds only its own lines) ----
import { welcome } from './core/welcome';
import { jobsSearch } from './jobs/jobs-search';
import { palette } from './core/palette';
import { jobsFeedback } from './jobs/jobs-feedback';
import { jobsPreferences } from './jobs/jobs-preferences';
import { jobsRerank } from './jobs/jobs-rerank';
import { jobsFilters } from './jobs/jobs-filters';
import { jobsPortals } from './jobs/jobs-portals';
import { jobsSaveSearch } from './jobs/jobs-save-search';
import { jobsToResume } from './jobs/jobs-to-resume';
import { bell } from './jobs/bell';
import { pipelineBoard } from './pipeline/pipeline-board';
import { firstResume } from './resumes/first-resume';
import { resumesLink } from './resumes/resumes-link';
import { resumesBrief } from './resumes/resumes-brief';
import { resumesResult } from './resumes/resumes-result';
import { resumesAts } from './resumes/resumes-ats';
import { resumesEdit } from './resumes/resumes-edit';
import { resumesPdf } from './resumes/resumes-pdf';
import { resumesAssistant } from './resumes/resumes-assistant';
import { resumesGenerators } from './resumes/resumes-generators';
import { resumesBatch } from './resumes/resumes-batch';
import { resumesDocuments } from './resumes/resumes-documents';
import { resumesAutoApply } from './resumes/resumes-auto-apply';
// missions-filter
import { resumesFilter } from './resumes/resumes-filter';
import { outreach } from './comms/outreach';
import { inbox } from './comms/inbox';
import { letters } from './comms/letters';
import { settingsAccount } from './settings/account';
import { settingsProfile } from './settings/profile';
import { settingsConnections } from './settings/connections';
import { settingsSources } from './settings/sources';
import { settingsPreferences } from './settings/preferences';
import { settingsSaved } from './settings/saved';
import { settingsLearning } from './settings/learning';
import { settingsResumeDefaults } from './settings/resume-defaults';
import { settingsPrivacy } from './settings/privacy';
// add-onboarding-sources (D18)
import { settingsProfileSources } from './settings/profile-sources';
import { firstRunSetup } from './core/first-run';
// remove-ask-claude-entry-points: the assistant tutorials (they replace ask-claude-improve D17's
// letters-improve and profile-improve, add-assistant D15's settings-assistant and resumes-chat)
import { assistantIntro } from './core/assistant-intro';
// assistant-full-coverage C5
import { assistantAct } from './core/assistant-act';
import { lettersAssistant } from './comms/letters-assistant';
import { profileAssistant } from './settings/profile-assistant';

/**
 * The tutorial catalogue. Built tutorials are registered in `TUTORIALS`; the rest of the planned
 * 29 are in `PLANNED` until their area team (T2a/T2b/T2c) builds them. The catalogue lint
 * (test/tutorials-lint.test.ts) checks ids, copy, targets, signals and area coverage.
 */
export const TUTORIALS: readonly TutorialDef[] = [
  welcome,
  jobsSearch,
  // T2a (tutorials-jobs) adds its tutorials here.
  palette,
  jobsFeedback,
  jobsPreferences,
  jobsRerank,
  jobsFilters,
  jobsPortals,
  jobsSaveSearch,
  jobsToResume,
  bell,
  pipelineBoard,
  // T2b (tutorials-resumes) adds its tutorials here.
  firstResume,
  resumesLink,
  resumesBrief,
  resumesResult,
  resumesAts,
  resumesEdit,
  resumesPdf,
  resumesAssistant,
  resumesGenerators,
  resumesBatch,
  // add-documents-library (D15)
  resumesDocuments,
  // add-auto-apply (D28)
  resumesAutoApply,
  // missions-filter
  resumesFilter,
  // T2c (tutorials-comms) adds its tutorials here.
  outreach,
  inbox,
  letters,
  settingsAccount,
  settingsProfile,
  settingsConnections,
  settingsSources,
  settingsPreferences,
  settingsSaved,
  settingsLearning,
  settingsResumeDefaults,
  settingsPrivacy,
  // add-onboarding-sources (D18)
  settingsProfileSources,
  firstRunSetup,
  // remove-ask-claude-entry-points
  assistantIntro,
  assistantAct,
  lettersAssistant,
  profileAssistant,
];

export interface AreaDef {
  id: string;
  label: string;
  /** The hub heading the area's tutorials sit under. */
  group: string;
}

export const GROUP_ORDER = ['Getting started', 'Jobs & discovery', 'Resumes & documents', 'Outreach, Inbox & Letters', 'Settings'] as const;

export const AREAS: readonly AreaDef[] = [
  { id: 'getting-started', label: 'Getting started', group: 'Getting started' },
  { id: 'jobs', label: 'Jobs', group: 'Jobs & discovery' },
  { id: 'resumes', label: 'Resumes', group: 'Resumes & documents' },
  { id: 'pipeline', label: 'Pipeline', group: 'Resumes & documents' },
  { id: 'outreach', label: 'Outreach', group: 'Outreach, Inbox & Letters' },
  { id: 'inbox', label: 'Inbox', group: 'Outreach, Inbox & Letters' },
  { id: 'letters', label: 'Letters', group: 'Outreach, Inbox & Letters' },
  { id: 'settings-account', label: 'Settings → Account', group: 'Settings' },
  { id: 'settings-profile', label: 'Settings → Profile', group: 'Settings' },
  { id: 'settings-resume', label: 'Settings → Resume defaults', group: 'Settings' },
  { id: 'settings-connections', label: 'Settings → Connections', group: 'Settings' },
  { id: 'settings-sources', label: 'Settings → Job sources', group: 'Settings' },
  { id: 'settings-preferences', label: 'Settings → Preferences', group: 'Settings' },
  { id: 'settings-saved', label: 'Settings → Saved searches', group: 'Settings' },
  { id: 'settings-learning', label: 'Settings → Learning', group: 'Settings' },
  { id: 'settings-privacy', label: 'Settings → Privacy & data', group: 'Settings' },
];

/** The tutorial "Learn this" starts on each area (design D14). */
const PRIMARY: Readonly<Record<string, string>> = {
  'getting-started': 'welcome',
  jobs: 'jobs-search',
  resumes: 'first-resume',
  pipeline: 'pipeline-board',
  outreach: 'outreach',
  inbox: 'inbox',
  letters: 'letters',
  'settings-account': 'settings-account',
  'settings-profile': 'settings-profile',
  'settings-resume': 'settings-resume',
  'settings-connections': 'settings-connections',
  'settings-sources': 'settings-sources',
  'settings-preferences': 'settings-preferences',
  'settings-saved': 'settings-saved',
  'settings-learning': 'settings-learning',
  'settings-privacy': 'settings-privacy',
};

/** Planned tutorials not built yet: listed in the hub as "Coming soon". Remove a line when it ships. */
export interface Planned {
  id: string;
  title: string;
  area: string;
  /** Which task builds it. */
  team: 'T2a' | 'T2b' | 'T2c';
}

export const PLANNED: readonly Planned[] = [
];

export function tutorialById(id: string): TutorialDef | undefined {
  return TUTORIALS.find((t) => t.id === id);
}

export function areaById(id: string): AreaDef | undefined {
  return AREAS.find((a) => a.id === id);
}

/** The area's primary tutorial, when it is built. */
export function primaryFor(area: string): TutorialDef | undefined {
  const id = PRIMARY[area];
  const t = id ? tutorialById(id) : undefined;
  return t && t.area === area ? t : undefined;
}

/** The area's built tutorials, the primary first. */
export function tutorialsFor(area: string): TutorialDef[] {
  const p = primaryFor(area);
  return [...(p ? [p] : []), ...TUTORIALS.filter((t) => t.area === area && t !== p)];
}

/** Stage and Settings areas whose primary tutorial is not built yet (T2 empties this list). */
export const TODO_AREAS: readonly string[] = AREAS.filter((a) => a.id !== 'getting-started' && !primaryFor(a.id)).map((a) => a.id);
