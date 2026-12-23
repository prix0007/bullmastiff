// Every stage registers itself here with ONE line, so the stage teams (T2a/T2b/T2c) touch only
// their own line and their own folder (frontend/src/stages/<stage>/).
export { default as jobs } from './jobs/stage';
export { default as resumes } from './resumes/stage';
export { default as pipeline } from './pipeline/stage';
export { default as outreach } from './outreach/stage';
export { default as inbox } from './inbox/stage';
export { default as letters } from './letters/stage';
export { default as settings } from './settings/stage';
