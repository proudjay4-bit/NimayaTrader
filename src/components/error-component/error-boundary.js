import React from 'react';
import PropTypes from 'prop-types';
import ChunkLoader from '@/components/loader/chunk-loader';
import { localize } from '@deriv-com/translations';
import ErrorComponent from './index';

// A lazy chunk can fail to load on any transient network hiccup (or a dev
// server restart). Those errors are retryable: remount the tree instead of
// dead-ending on the "Sorry for the interruption" card.
const TRANSIENT_LOAD_ERROR_PATTERN =
    /ChunkLoadError|Loading chunk [\w.-]+ failed|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

const is_transient_load_error = error => {
    if (!error) return false;
    if (error.name === 'ChunkLoadError') return true;
    return TRANSIENT_LOAD_ERROR_PATTERN.test(String(error.message ?? error));
};

const RETRY_DELAY_MS = 1500;
const MAX_CHUNK_RETRIES = 2;

class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, is_retrying: false, retry_count: 0 };
        this.retry_timeout = null;
    }

    componentDidCatch = (error, info) => {
        if (window.TrackJS) window.TrackJS.console.log(this.props.root_store);

        if (is_transient_load_error(error) && this.state.retry_count < MAX_CHUNK_RETRIES) {
            this.setState(prev => ({
                is_retrying: true,
                error,
                info,
                retry_count: prev.retry_count + 1,
            }));
            this.retry_timeout = setTimeout(() => {
                this.setState({ hasError: false, is_retrying: false, error: null });
            }, RETRY_DELAY_MS);
            return;
        }

        this.setState({
            hasError: true,
            error,
            info,
        });
    };

    componentWillUnmount() {
        clearTimeout(this.retry_timeout);
    }

    render() {
        if (this.state.hasError) return <ErrorComponent should_show_refresh={true} />;
        if (this.state.is_retrying) return <ChunkLoader message={localize('Loading...')} />;
        return this.props.children;
    }
}

ErrorBoundary.propTypes = {
    root_store: PropTypes.object,
    children: PropTypes.oneOfType([PropTypes.string, PropTypes.arrayOf(PropTypes.node), PropTypes.node]),
};

export default ErrorBoundary;
