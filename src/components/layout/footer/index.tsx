// @ts-nocheck — vendored bot code with known upstream type gaps; see AGENTS.md
import { useApiBase } from '@/hooks/useApiBase';
import FullScreen from './FullScreen';
import LogoutFooter from './LogoutFooter';
import NetworkStatus from './NetworkStatus';
import ServerTime from './ServerTime';
import './footer.scss';

const Footer = () => {
    const { isAuthorized } = useApiBase();

    return (
        <footer className='app-footer'>
            <FullScreen />
            {isAuthorized && <LogoutFooter />}
            <ServerTime />
            <div className='app-footer__vertical-line' />
            <NetworkStatus />
        </footer>
    );
};

export default Footer;
