import { definePterodactylExtension } from '@pterodactyl/sdk';
import DashboardLaunchpad from './components/DashboardLaunchpad';
import './styles.css';

export default definePterodactylExtension({
    setup({ slots, screens }) {
        slots.register('dashboard.after', DashboardLaunchpad);
        screens.register('launchpad', () => import('./screens/LaunchpadScreen'));
        screens.register('admin-links', () => import('./screens/AdminLinksScreen'));
    },
});
