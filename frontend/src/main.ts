// Boot: styles (Shoelace dark theme, then our tokens mapped onto it), local Shoelace assets, shell.
import '@shoelace-style/shoelace/dist/themes/dark.css';
import './design/tokens.css';
import './design/shoelace-theme.css';
import './design/base.css';
import { setupShoelace } from './components/shoelace';
import './shell/hud-app';

setupShoelace();
