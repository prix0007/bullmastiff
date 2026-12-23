/**
 * The setup wizard's step components, one chunk loaded when `hud-onboarding` opens (`show()`),
 * so the main bundle carries only the wizard's frame and its About you step. The resume and review
 * steps' source fields (shared with Settings → Profile, itself a lazy stage) come with them.
 */
import './onboarding-step-welcome';
import './onboarding-step-ai';
import './onboarding-step-gmail';
import './onboarding-step-browser';
import './onboarding-step-ready';
import './onboarding-folder-import';
import '../sources/hud-import-review';
import '../sources/hud-link-fields';
import '../sources/hud-resume-drop';
