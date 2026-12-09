import { createApp } from 'vue';
import './styles/tokens.css';
import './styles/ui.css';
import './styles/shell.css';
import App from './App.vue';
import { installReasonSuggestions } from './lib/reason-suggest';

installReasonSuggestions();
createApp(App).mount('#app');
