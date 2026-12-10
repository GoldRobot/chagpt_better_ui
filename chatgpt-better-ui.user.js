// ==UserScript==
// @name         ChatGPT Enter Fix - Regular and Work
// @namespace    local.chatgpt.enter-fix
// @version      1.1.21
// @description  Sidebar Work usage gauges and clearer chat links. Uses ChatGPT's native keyboard settings.
// @match        https://chatgpt.com/*
// @run-at       document-start
// @grant        none
// @updateURL    https://raw.githubusercontent.com/GoldRobot/chagpt_better_ui/master/chatgpt-better-ui.user.js
// @downloadURL  https://raw.githubusercontent.com/GoldRobot/chagpt_better_ui/master/chatgpt-better-ui.user.js
// @license      MIT
// ==/UserScript==

// Work usage gauges. Endpoint and response shape verified from the supplied HAR.
// Session headers are reused in memory, only for same-origin usage requests.
// No credentials, usage records, or identifiers are written to persistent storage.
(() => {
    'use strict';
    if (location.hostname !== 'chatgpt.com' || window.__tmWorkUsageGauges) {return;}
    window.__tmWorkUsageGauges = true;

    const endpoint = '/backend-api/wham/usage';
    const usageTriggerSelector = '#app-shell-sidebar button[aria-label="Usage"][aria-haspopup="menu"]';
    const originalFetch = window.fetch.bind(window);
    const copiedHeaders = [
        'authorization', 'chatgpt-account-id', 'originator',
        'x-openai-web-frontend', 'x-openai-codex-window-type',
        'x-openai-rate-limit-join-workspace', 'x-openai-codex-pricing-chooser'
    ];
    const sessionHeaders = new Headers();
    let scopeVersion = 0;
    let account = '';
    let generation = 0;
    let usage = null;
    let requestSerial = 0;
    let settledSerial = 0;
    let activeRequest = null;
    const observedRequests = new Map();
    let nextPollAt = 0;
    let pollTimer = null;
    let failureCount = 0;
    let failureStatus = 0;
    let notice = 'Connecting…';
    let scheduleId = null;
    let activeTrigger = null;
    const triggers = new Set();
    const managedAttributes = ['title', 'aria-description'];
    const originalAttributes = new WeakMap();
    const triggerResizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleMount) : null;
    const replacementAttribute = 'data-tm-work-usage';
    const pollInterval = 60000;
    const requestTimeout = 15000;
    const labels = { session: 'Session', week: 'Weekly' };

    function normalizeWindow(value, receivedAt) {
        if (!value || typeof value.used_percent !== 'number' || !Number.isFinite(value.used_percent)
            || value.used_percent < 0 || value.used_percent > 100) {return null;}
        const absoluteReset = typeof value.reset_at === 'number' ? value.reset_at * 1000 : NaN;
        const relativeReset = typeof value.reset_after_seconds === 'number'
            ? receivedAt + Math.max(0, value.reset_after_seconds) * 1000 : NaN;
        // Check the converted values too: finite seconds can overflow in milliseconds.
        const resetAt = [absoluteReset, relativeReset].find(timestamp =>
            Number.isFinite(timestamp) && timestamp >= 0 && timestamp <= 8640000000000000) ?? null;
        return {
            remaining: Math.max(0, Math.min(100, 100 - value.used_percent)),
            resetAt,
            receivedAt
        };
    }

    function normalizeLimits(rateLimit, receivedAt) {
        const windows = { session: null, week: null };
        const issues = new Set();
        const seen = new Set();
        let unclassified = false;
        for (const value of [rateLimit.primary_window, rateLimit.secondary_window]) {
            // Only an explicit null means the account has no such window.
            if (value === null) {continue;}
            const seconds = value?.limit_window_seconds;
            const key = seconds === 18000 ? 'session' : seconds === 604800 ? 'week' : null;
            if (!key) {
                issues.add(typeof seconds === 'number' ? 'Unsupported usage window' : 'Usage format unavailable');
                unclassified = true;
                continue;
            }
            const normalized = seen.has(key) ? null : normalizeWindow(value, receivedAt);
            seen.add(key);
            if (!normalized) {issues.add(`${labels[key]} unavailable`);}
            // Keep an unreadable known window visible as an em dash.
            windows[key] = normalized || { remaining: null, resetAt: null, receivedAt: 0 };
        }
        if (unclassified) {
            // An unknown record is not evidence that a previous allowance vanished.
            for (const key of Object.keys(windows)) {
                if (!seen.has(key) && usage?.[key]) {
                    windows[key] = { remaining: null, resetAt: null, receivedAt: 0 };
                }
            }
        }
        return { windows, issues: Array.from(issues) };
    }

    function rememberHeaders(headers, replace = false) {
        let changed = false;
        for (const name of copiedHeaders) {
            const value = headers.get(name);
            if (value && value !== sessionHeaders.get(name)) {
                sessionHeaders.set(name, value);
                changed = true;
            } else if (!value && replace && sessionHeaders.has(name)) {
                sessionHeaders.delete(name);
                changed = true;
            }
        }
        return changed;
    }

    function requestContext(headers) {
        return {
            id: ++requestSerial, generation, scopeVersion,
            account: headers.get('chatgpt-account-id') || '', headers: new Headers(headers),
            cachedHeaders: new Headers(sessionHeaders),
            deadline: Date.now() + requestTimeout
        };
    }

    function isCurrent(context) {
        return context.generation === generation && context.id > settledSerial
            && (!context.account || !account || context.account === account);
    }

    function retryDelay(response, base = pollInterval) {
        const delay = Math.min(base * (2 ** Math.min(failureCount++, 5)), 900000);
        const retryAfter = response?.headers?.get('retry-after');
        if (!retryAfter) {return delay;}
        const seconds = Number(retryAfter);
        const serverDelay = Number.isFinite(seconds) ? Math.max(0, seconds * 1000)
            : Math.max(0, Date.parse(retryAfter) - Date.now());
        return Math.max(delay, Number.isFinite(serverDelay) ? serverDelay : 0);
    }

    function failed(context, message, response) {
        if (!isCurrent(context)) {return;}
        settledSerial = context.id;
        failureStatus = response?.status || 0;
        notice = message;
        nextPollAt = Date.now() + retryDelay(response);
        render();
    }

    function receive(data, context) {
        if (!isCurrent(context)) {return;}
        const responseAccount = typeof data.account_id === 'string' ? data.account_id : '';
        if (responseAccount && ((context.account && responseAccount !== context.account)
            || (account && responseAccount !== account && context.scopeVersion !== scopeVersion))) {
            failed(context, 'Waiting for current account usage');
            return;
        }
        if (!data.rate_limit || typeof data.rate_limit !== 'object' || Array.isArray(data.rate_limit)) {
            failed(context, 'Usage format unavailable');
            return;
        }
        if (account && responseAccount && responseAccount !== account) {
            // An unscoped request follows the signed-in/default account. Its fresh
            // response may establish a new account without an account request header.
            account = responseAccount;
            usage = null;
            failureCount = 0;
            const currentHeaders = new Headers(context.headers);
            for (const name of copiedHeaders) {
                const current = sessionHeaders.get(name);
                // Preserve only individual headers changed while this response
                // was pending; discard old credentials absent from its request.
                if (current !== context.cachedHeaders.get(name)) {
                    if (current) {currentHeaders.set(name, current);}
                    else {currentHeaders.delete(name);}
                }
            }
            currentHeaders.delete('chatgpt-account-id');
            rememberHeaders(currentHeaders, true);
            if (activeRequest?.context.account && activeRequest.context.account !== account) {
                activeRequest.controller.abort();
            }
        }
        const receivedAt = Date.now();
        const { windows, issues } = normalizeLimits(data.rate_limit, receivedAt);
        if (!account && responseAccount) {account = responseAccount;}
        settledSerial = context.id;
        usage = windows;
        failureStatus = 0;
        const resetTimes = Object.values(windows).map(value => value?.resetAt).filter(value => value !== null && value !== undefined);
        const expired = resetTimes.some(value => value <= receivedAt);
        if (issues.length || expired) {
            notice = issues.length ? issues.join(' · ') : 'Reset pending refresh';
            nextPollAt = receivedAt + retryDelay(null, expired && !issues.length ? 30000 : pollInterval);
        } else {
            failureCount = 0;
            notice = Object.values(windows).some(Boolean) ? '' : 'No usage limits reported';
            nextPollAt = Math.min(receivedAt + pollInterval, ...resetTimes);
        }
        render();
    }

    function observeRequest(input, init) {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
        if (url.origin !== location.origin || !url.pathname.startsWith('/backend-api/')) {return null;}
        const headers = new Headers(init?.headers ?? (typeof input === 'object' ? input.headers : undefined));
        const incomingAccount = headers.get('chatgpt-account-id');
        if (incomingAccount) {scopeVersion++;}
        let changed = false;
        if (incomingAccount && incomingAccount !== account) {
            generation++;
            account = incomingAccount;
            usage = null;
            settledSerial = 0;
            failureCount = 0;
            failureStatus = 0;
            nextPollAt = 0;
            rememberHeaders(headers, true);
            observedRequests.clear();
            activeRequest?.controller.abort();
            notice = 'Connecting…';
            changed = true;
            render();
        }
        changed = rememberHeaders(headers) || changed;
        if (changed && (failureStatus === 401 || failureStatus === 403)) {
            failureCount = 0;
            failureStatus = 0;
            nextPollAt = 0;
        }
        const context = url.pathname === endpoint ? requestContext(headers) : null;
        if (context) {observedRequests.set(context.id, context);}
        if (changed || context) {schedulePoll();}
        return context;
    }

    async function consume(response, context) {
        if (!isCurrent(context)) {return;}
        if (!response.ok) {
            failed(context, response.status === 401 || response.status === 403
                ? 'Waiting for app sign-in' : `Usage unavailable (${response.status})`, response);
            return;
        }
        try {
            const data = await response.json();
            if (!data || typeof data !== 'object') {throw new Error('Invalid usage');}
            receive(data, context);
        } catch {
            failed(context, 'Usage format unavailable');
        }
    }

    // Observe the app's own requests without changing their arguments or responses.
    window.fetch = function (input, init) {
        let context = null;
        try { context = observeRequest(input, init); } catch { /* Preserve the original fetch behavior. */ }
        const responsePromise = originalFetch(input, init);
        if (context) {
            responsePromise.then(response => {
                return consume(response.clone(), context);
            }).catch(() => {
                failed(context, usage ? 'Refresh failed · last known usage' : 'Usage unavailable · retrying');
            }).finally(() => {
                observedRequests.delete(context.id);
                schedulePoll();
            });
        }
        return responsePromise;
    };

    function duration(milliseconds) {
        const minutes = Math.max(0, Math.ceil(milliseconds / 60000));
        const days = Math.floor(minutes / 1440);
        const hours = Math.floor((minutes % 1440) / 60);
        if (days) {return `${days}d ${hours}h`;}
        if (hours) {return `${hours}h ${minutes % 60}m`;}
        return `${minutes}m`;
    }

    // Keep the native menu button. While gauges are shown, synchronize its
    // description and tooltip, then restore the latest native values on release.
    const host = document.createElement('span');
    host.id = 'tm-work-usage-gauges';
    host.style.cssText = 'display:none;width:100%;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
        <style>
            :host{font:12px/1.3 system-ui,sans-serif;color:var(--color-text,CanvasText);color-scheme:inherit;text-align:start}
            .row{display:flex;flex-direction:column;align-items:stretch;gap:3px;width:100%}
            .gauge{display:block;position:relative;isolation:isolate;overflow:hidden;min-width:0;width:100%;box-sizing:border-box;padding:1px 6px;border-radius:6px;
                color:inherit;text-decoration:none;
                border:1px solid color-mix(in srgb,currentColor 16%,transparent);
                background:Canvas}
            .gauge[hidden]{display:none}
            .heading{position:relative;z-index:1;display:flex;justify-content:space-between;gap:6px;align-items:baseline}
            .name{opacity:.7;font-size:11px;white-space:nowrap}.value{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
            .short-name{display:none}
            .track{position:absolute;inset:0;z-index:0;pointer-events:none}
            .fill{height:100%;opacity:.18;background:#10a37f;transition:width .25s ease}
            .status{opacity:.65;max-width:100%;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.status[data-stale=true]{color:#be8b23;opacity:1}
            :host([data-compact]) .gauge{padding:1px 2px}
            :host([data-compact]) .heading{gap:2px}
            :host([data-compact]) .name{display:none}
            :host([data-compact]) .short-name{display:inline;font-size:10px;opacity:.7}
            :host([data-compact]) .value{font-size:11px}
            :host([data-compact]) .status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
        </style>
        <span class="row" aria-label="Work usage limits">
            <span class="gauge" data-window="session"><span class="heading"><span class="name">Session</span><span class="short-name" aria-hidden="true">S</span><span class="value">—</span></span><span class="track" role="progressbar" aria-label="Session allowance remaining" aria-valuemin="0" aria-valuemax="100"><span class="fill" style="display:block;width:0"></span></span></span>
            <span class="gauge" data-window="week"><span class="heading"><span class="name">Weekly</span><span class="short-name" aria-hidden="true">W</span><span class="value">—</span></span><span class="track" role="progressbar" aria-label="Weekly allowance remaining" aria-valuemin="0" aria-valuemax="100"><span class="fill" style="display:block;width:0"></span></span></span>
            <span class="status" role="status">Connecting…</span>
        </span>`;
    const status = shadow.querySelector('.status');
    const gaugeNodes = Object.fromEntries(Object.keys(labels).map(key => {
        const gauge = shadow.querySelector(`[data-window="${key}"]`);
        return [key, {
            gauge, value: gauge.querySelector('.value'), fill: gauge.querySelector('.fill'),
            track: gauge.querySelector('.track'), name: gauge.querySelector('.name'), previous: {}
        }];
    }));

    function setText(node, value) {
        if (node.textContent !== value) {node.textContent = value;}
    }

    function render() {
        if (!host.isConnected || document.visibilityState === 'hidden') {return;}
        const now = Date.now();
        const descriptions = [];
        for (const key of ['session', 'week']) {
            const nodes = gaugeNodes[key];
            const { gauge, previous } = nodes;
            const windowData = usage?.[key];
            const expired = windowData?.resetAt != null && windowData.resetAt <= now;
            const known = typeof windowData?.remaining === 'number' && !expired;
            const remaining = known ? windowData.remaining : 0;
            const label = labels[key];
            const countdown = known && windowData.resetAt ? duration(windowData.resetAt - now) : '';
            if (windowData) {
                descriptions.push(`${label}: ${known ? `${Math.round(remaining)}% remaining` : 'unavailable'}${countdown ? ` · ${countdown}` : ''}`);
            }
            const hidden = !windowData;
            if (hidden !== previous.hidden) {gauge.hidden = hidden;}
            setText(nodes.value, known ? `${Math.round(remaining)}%` : '—');
            setText(nodes.name, countdown ? `${label} · ${countdown}` : label);
            if (remaining !== previous.remaining) {
                nodes.fill.style.width = `${remaining}%`;
                nodes.fill.style.background = remaining <= 20 ? '#e05b55' : remaining <= 40 ? '#c99528' : '#10a37f';
            }
            if (known !== previous.known || remaining !== previous.remaining) {
                if (known) {nodes.track.setAttribute('aria-valuenow', String(remaining));}
                else {nodes.track.removeAttribute('aria-valuenow');}
                gauge.setAttribute('aria-label', `${label} allowance: ${known ? `${Math.round(remaining)}% remaining.` : 'Unavailable.'}`);
            }
            nodes.previous = { hidden, remaining, known };
        }
        const stale = usage && Object.values(usage).some(w => w?.receivedAt && now - w.receivedAt > 180000);
        const expired = usage && Object.values(usage).some(w => w?.resetAt && w.resetAt <= now);
        const visibleNotice = navigator.onLine === false ? (usage ? 'Offline · last known usage' : 'Offline') : notice;
        setText(status, visibleNotice || (expired ? 'Reset pending refresh' : stale ? 'Stale usage' : usage ? '' : 'Connecting…'));
        const hidden = !status.textContent;
        if (status.hidden !== hidden) {status.hidden = hidden;}
        const staleValue = String(Boolean(stale || expired));
        if (status.dataset.stale !== staleValue) {status.dataset.stale = staleValue;}
        const showGauges = descriptions.length > 0;
        if (host.style.display !== (showGauges ? 'block' : 'none')) {host.style.display = showGauges ? 'block' : 'none';}
        if (activeTrigger) {
            if (activeTrigger.hasAttribute(replacementAttribute) !== showGauges) {activeTrigger.toggleAttribute(replacementAttribute, showGauges);}
            if (showGauges) {
                if (status.textContent) {descriptions.push(status.textContent);}
                applyAttribute(activeTrigger, 'title', descriptions.join('\n') + '\nClick to open usage');
                applyAttribute(activeTrigger, 'aria-description', descriptions.join('. '));
            } else {
                restoreAttributes(activeTrigger);
            }
        }
    }

    function canPoll() {
        return host.isConnected && document.visibilityState !== 'hidden' && navigator.onLine !== false
            && activeTrigger && isVisibleTrigger(activeTrigger);
    }

    function schedulePoll() {
        window.clearTimeout(pollTimer);
        pollTimer = null;
        if (!canPoll() || activeRequest) {return;}
        const now = Date.now();
        let due = nextPollAt;
        for (const [id, context] of observedRequests) {
            if (!isCurrent(context) || context.deadline <= now) {
                observedRequests.delete(id);
            } else {
                // Give the app's own usage request time to supply a fresh reading.
                due = Math.max(due, context.deadline);
            }
        }
        // Long server Retry-After dates must not overflow a browser's timer.
        pollTimer = window.setTimeout(poll, Math.min(2147483647, Math.max(0, due - now)));
    }

    async function poll() {
        pollTimer = null;
        if (!canPoll() || activeRequest) {return;}
        if (Date.now() < nextPollAt || Array.from(observedRequests.values()).some(context =>
            isCurrent(context) && context.deadline > Date.now())) {
            schedulePoll();
            return;
        }
        const headers = new Headers(sessionHeaders);
        headers.set('accept', 'application/json');
        const context = requestContext(headers);
        const controller = new AbortController();
        const request = { context, controller };
        activeRequest = request;
        const timeout = window.setTimeout(() => controller.abort(), requestTimeout);
        try {
            const response = await originalFetch(endpoint, {
                method: 'GET', credentials: 'same-origin', cache: 'no-store', headers, signal: controller.signal
            });
            await consume(response, context);
        } catch {
            failed(context, usage ? 'Refresh failed · last known usage' : 'Usage unavailable · retrying');
        } finally {
            window.clearTimeout(timeout);
            if (activeRequest === request) {activeRequest = null;}
            schedulePoll();
        }
    }

    function isVisibleTrigger(node) {
        if (!node.isConnected || node.closest('[aria-hidden="true"], [hidden], [inert]')) {return false;}
        // Expanded and rail controls coexist, with the inactive sidebar hidden.
        if (!node.getClientRects().length) {return false;}
        const style = window.getComputedStyle(node);
        return style.visibility !== 'hidden' && style.visibility !== 'collapse';
    }

    function installSidebarStyles() {
        if (document.getElementById('tm-sidebar-usage-styles')) {return;}
        const style = document.createElement('style');
        style.id = 'tm-sidebar-usage-styles';
        style.textContent = `
            #app-shell-sidebar button[${replacementAttribute}] {
                display:inline-flex !important;box-sizing:border-box !important;
                width:148px !important;min-width:0 !important;max-width:100% !important;
                height:auto !important;min-height:36px !important;max-height:none !important;aspect-ratio:auto !important;
                padding:2px !important;flex:0 0 auto !important;
                align-items:center !important;justify-content:center !important;
            }
            #app-shell-sidebar button[${replacementAttribute}] > :not(#tm-work-usage-gauges) {
                display:none !important;
            }
            #app-shell-sidebar [data-app-navigation-rail] button[${replacementAttribute}] {
                width:44px !important;padding:0 !important;
            }
        `;
        (document.head || document.documentElement).append(style);
    }

    function applyAttribute(trigger, name, value) {
        const saved = originalAttributes.get(trigger)[name];
        const current = trigger.getAttribute(name);
        if (saved.applied === null || current !== saved.applied) {saved.original = current;}
        if (current !== value) {trigger.setAttribute(name, value);}
        saved.applied = value;
    }

    function restoreAttributes(trigger) {
        const attributes = originalAttributes.get(trigger);
        if (!attributes) {return;}
        for (const name of managedAttributes) {
            const saved = attributes[name];
            if (saved.applied === null) {continue;}
            if (trigger.getAttribute(name) === saved.applied) {
                if (saved.original === null) {trigger.removeAttribute(name);}
                else {trigger.setAttribute(name, saved.original);}
            }
            saved.applied = null;
        }
    }

    function releaseTrigger() {
        if (!activeTrigger) {return;}
        activeTrigger.removeAttribute(replacementAttribute);
        restoreAttributes(activeTrigger);
        originalAttributes.delete(activeTrigger);
        activeTrigger = null;
    }

    function mount() {
        scheduleId = null;
        for (const trigger of triggers) {
            if (!trigger.isConnected || !trigger.matches(usageTriggerSelector)) {
                triggers.delete(trigger);
                triggerResizeObserver?.unobserve(trigger);
            }
        }
        const trigger = triggers.has(activeTrigger) && isVisibleTrigger(activeTrigger)
            ? activeTrigger : Array.from(triggers).find(isVisibleTrigger);
        if (trigger !== activeTrigger) {releaseTrigger();}
        if (!trigger) {
            if (host.isConnected) {host.remove();}
            schedulePoll();
            return;
        }
        activeTrigger = trigger;
        if (!originalAttributes.has(trigger)) {
            originalAttributes.set(trigger, Object.fromEntries(managedAttributes.map(name =>
                [name, { original: trigger.getAttribute(name), applied: null }])));
        }
        installSidebarStyles();
        const compact = Boolean(trigger.closest('[data-app-navigation-rail]'));
        if (host.hasAttribute('data-compact') !== compact) {host.toggleAttribute('data-compact', compact);}
        if (host.parentNode !== trigger) {trigger.append(host);}
        render();
        schedulePoll();
    }

    function scheduleMount() {
        if (scheduleId === null) {scheduleId = window.setTimeout(mount, 100);}
    }
    function discoverTriggers(root) {
        const sidebar = document.getElementById('app-shell-sidebar');
        if (!sidebar) {return false;}
        // Message streaming can add many nodes. Search only sidebar subtrees,
        // including a newly inserted/renamed sidebar, never those message nodes.
        if (root === document || root.contains(sidebar)) {root = sidebar;}
        else if (!sidebar.contains(root)) {return false;}
        let changed = false;
        const found = root.matches?.(usageTriggerSelector) ? [root] : [];
        if (root.firstElementChild) {found.push(...root.querySelectorAll(usageTriggerSelector));}
        for (const trigger of found) {
            if (!triggers.has(trigger)) {
                triggers.add(trigger);
                triggerResizeObserver?.observe(trigger);
                changed = true;
            }
        }
        return changed;
    }

    function containsTrigger(node) {
        return Array.from(triggers).some(trigger => node === trigger || node.contains(trigger));
    }

    new MutationObserver(records => {
        let changed = false;
        for (const record of records) {
            if (record.type === 'attributes') {
                if (managedAttributes.includes(record.attributeName)) {
                    const saved = originalAttributes.get(record.target)?.[record.attributeName];
                    // Ignore our own writes, but promptly reconcile native changes.
                    if (record.target === activeTrigger && saved?.applied != null
                        && record.target.getAttribute(record.attributeName) !== saved.applied) {changed = true;}
                    continue;
                }
                if (containsTrigger(record.target)) {changed = true;}
                if (['aria-label', 'aria-haspopup', 'id'].includes(record.attributeName)) {
                    if (discoverTriggers(record.target)) {changed = true;}
                }
            } else {
                for (const node of record.removedNodes) {
                    if (node === host || (node.nodeType === 1 && (node.contains(host) || containsTrigger(node)))) {changed = true;}
                }
                for (const node of record.addedNodes) {
                    if (node.nodeType === 1 && node !== host && discoverTriggers(node)) {changed = true;}
                }
                if (activeTrigger && record.target === activeTrigger && host.parentNode !== activeTrigger) {changed = true;}
            }
        }
        if (changed) {scheduleMount();}
    }).observe(document, {
        childList: true, subtree: true, attributes: true,
        attributeFilter: ['aria-hidden', 'hidden', 'inert', 'style', 'class', 'aria-label', 'aria-haspopup', 'id', 'data-app-navigation-rail', ...managedAttributes]
    });
    discoverTriggers(document);
    scheduleMount();
    window.setInterval(render, 15000);
    function refreshWhenVisible() {
        scheduleMount();
        render();
        schedulePoll();
    }
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    window.addEventListener('resize', scheduleMount, { passive: true });
    window.addEventListener('online', refreshWhenVisible);
    window.addEventListener('offline', refreshWhenVisible);
})();

// Make text links easier to recognize in rendered chat messages.
(() => {
    'use strict';
    if (location.hostname !== 'chatgpt.com') {return;}

    function installLinkStyles() {
        if (document.getElementById('tm-chat-message-link-styles')) {return;}
        const roots = [
            '[data-markdown-text-style="assistant-message"]',
            '[data-markdown-text-tone="user-message"]',
            '[data-message-author-role] .markdown',
            '[data-message-author-role="user"] .whitespace-pre-wrap'
        ];
        const links = ':is(' + roots.join(',') + ') a[href]:not([role="button"])';
        const inlineMention = '[data-appearance="inline-mention"]';
        const outsideCitation = ':not([data-testid="chatgpt-citation"], [data-testid="chatgpt-citation"] *)';
        const plainLinks = links + ':not(:has(> ' + inlineMention + '))';
        const mentionLinks = links + ':has(> ' + inlineMention + ')';
        const surfaces = ':is(' + plainLinks + ', ' + links + ' > ' + inlineMention + ')';
        const hoverSurfaces = ':is(' + plainLinks + ':hover, ' + links + ':hover > ' + inlineMention + ')';
        const focusSurfaces = ':is(' + plainLinks + ':focus-visible, ' + links + ':focus-visible > ' + inlineMention + ')';
        const style = document.createElement('style');
        style.id = 'tm-chat-message-link-styles';
        // Work colors the inner mention, not necessarily its anchor. Paint that
        // element so currentColor follows the actual text across appearance changes.
        // Keep citation dimensions and all native navigation/preview behavior.
        style.textContent = `
            ${surfaces} {
                text-decoration-line: underline !important;
                text-decoration-style: solid !important;
                text-decoration-thickness: 1.5px !important;
                text-underline-offset: 3px !important;
                background-color: color-mix(in srgb, currentColor 14%, transparent) !important;
                border-radius: 4px;
                box-decoration-break: clone;
                -webkit-box-decoration-break: clone;
            }
            ${mentionLinks} {
                background-color: transparent !important;
                text-decoration: none !important;
            }
            ${mentionLinks}${outsideCitation} {
                padding: 0;
            }
            ${surfaces}${outsideCitation} {
                padding: 1px 3px;
            }
            ${hoverSurfaces} {
                background-color: color-mix(in srgb, currentColor 20%, transparent) !important;
                text-decoration-thickness: 2px !important;
            }
            ${focusSurfaces} {
                background-color: color-mix(in srgb, currentColor 20%, transparent) !important;
                outline: 2px solid currentColor;
                outline-offset: 2px;
            }
        `;
        (document.head || document.documentElement).append(style);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', installLinkStyles, { once: true });
    } else {
        installLinkStyles();
    }
})();


