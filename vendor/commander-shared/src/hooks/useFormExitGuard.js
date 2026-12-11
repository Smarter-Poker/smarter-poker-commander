import { useEffect, useRef } from 'react';
import Router from 'next/router';
import { installFormExitGuard } from './formExitGuard.mjs';

// A form supplies its current dirty and saving state. A menu can open over it;
// confirmation is needed only when dismissing the form or leaving the route.
export function useFormExitGuard(dirty, saving) {
    const current = useRef({ dirty, saving });
    current.current = { dirty, saving };
    function canLeave() {
        if (current.current.saving) return false;
        return !current.current.dirty || window.confirm('Discard Your Unsaved Changes?');
    }

    useEffect(() => {
        if (!dirty && !saving) return;
        const remove = installFormExitGuard(window, Router.events, canLeave);
        return () => remove();
    }, [dirty, saving]);
    return canLeave;
}

// On phones the soft keyboard may shrink only the visual viewport. Anchor the
// scrollable dialog inside that visible rectangle, including iOS viewport pan.
export function useFormViewport(open) {
    const overlay = useRef(null);
    useEffect(() => {
        const viewport = window.visualViewport;
        const element = overlay.current;
        if (!open || !viewport || !element) return;
        function fit() {
            element.style.top = viewport.offsetTop + 'px';
            element.style.height = viewport.height + 'px';
            element.style.bottom = 'auto';
        }
        fit();
        viewport.addEventListener('resize', fit);
        viewport.addEventListener('scroll', fit);
        return () => {
            viewport.removeEventListener('resize', fit);
            viewport.removeEventListener('scroll', fit);
        };
    }, [open]);
    return overlay;
}
