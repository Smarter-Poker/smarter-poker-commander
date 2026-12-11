// Next changes the address before it announces a browser history traversal.
export function installFormExitGuard(win, events, canLeave) {
    const initialUrl = win.location.href;
    const initialState = win.history.state;
    const originalIndex = win.navigation?.currentEntry?.index;
    function beforeUnload(event) {
        event.preventDefault();
        event.returnValue = '';
    }
    let restoring = false;
    function beforeRoute(url, options) {
        if (restoring && win.location.href === initialUrl && new URL(url, initialUrl).href === initialUrl) {
            restoring = false;
            return;
        }
        if (canLeave()) return;
        // A history traversal changes the address before Next announces
        // the route. Put the browser back on the still-open form.
        if (win.location.href !== initialUrl) {
            const index = win.navigation?.currentEntry?.index;
            if (Number.isInteger(index) && Number.isInteger(originalIndex) && index !== originalIndex) {
                restoring = true;
                win.history.go(originalIndex - index);
            } else {
                win.history.pushState(initialState, '', initialUrl);
            }
        }
        const error = Object.assign(new Error('Navigation Cancelled'), { cancelled: true });
        events.emit('routeChangeError', error, url, options);
        throw error;
    }
    // Next handles cancellation here before committing the route. A throw
    // from routeChangeStart escapes its cancellation handler.
    win.addEventListener('beforeunload', beforeUnload);
    events.on('beforeHistoryChange', beforeRoute);
    return () => {
        win.removeEventListener('beforeunload', beforeUnload);
        events.off('beforeHistoryChange', beforeRoute);
    };
}
