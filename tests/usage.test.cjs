const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, workForm, sidebar, windowData, plus, pro } = require('./helpers.cjs');

test('fresh unscoped app usage adopts a new account and discards old scope and readings', async t => {
    const h = setup(t);
    const oldHeaders = { authorization: 'Bearer synthetic-old', 'chatgpt-account-id': 'account-a' };
    h.pageFetch({ headers: oldHeaders }); await h.tick(100);
    await h.respond(0, { ...plus(), account_id: 'account-a' });
    h.pageFetch({ headers: oldHeaders });
    h.pageFetch({ headers: { authorization: 'Bearer synthetic-new' } });
    await h.respond(2, { ...pro(60), account_id: 'account-b' });
    await h.respond(1, { ...plus(1), account_id: 'account-a' });
    assert.equal(h.value('week'), '40%'); assert.equal(h.status(), '');
    assert.equal(h.gauge('session').hidden, true);
    await h.tick(60000);
    assert.equal(h.requests.length, 4);
    assert.equal(h.requests[3].init.headers.get('chatgpt-account-id'), null);
    assert.equal(h.requests[3].init.headers.get('authorization'), 'Bearer synthetic-new');
    await h.respond(3, { ...pro(65), account_id: 'account-b' });
    assert.equal(h.value('week'), '35%');
});

test('unscoped automatic polling can follow a changed cookie account', async t => {
    const h = setup(t); await h.tick(100);
    await h.respond(0, { ...pro(), account_id: 'account-a' });
    await h.tick(60000); await h.respond(1, { ...pro(50), account_id: 'account-b' });
    assert.equal(h.value('week'), '50%'); assert.equal(h.status(), '');
});

test('explicit account mismatches and superseded unscoped responses remain rejected', async t => {
    const h = setup(t); const headers = { 'chatgpt-account-id': 'account-a' };
    h.pageFetch({ headers }); await h.tick(100);
    await h.respond(0, { ...pro(), account_id: 'account-a' });
    h.pageFetch({ headers }); await h.respond(1, { ...pro(60), account_id: 'account-b' });
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /current account/);
    h.pageFetch();
    h.window.fetch('/backend-api/example', { headers });
    await h.respond(2, { ...pro(60), account_id: 'account-b' });
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /current account/);
});

test('account adoption preserves newer credentials observed while the response was pending', async t => {
    const h = setup(t);
    h.pageFetch({ headers: { authorization: 'Bearer synthetic-old', 'chatgpt-account-id': 'account-a' } });
    await h.tick(100); await h.respond(0, { ...pro(), account_id: 'account-a' });
    h.pageFetch({ headers: { authorization: 'Bearer synthetic-new' } });
    h.window.fetch('/backend-api/example', { headers: { authorization: 'Bearer synthetic-newest' } });
    await h.respond(1, { ...pro(40), account_id: 'account-b' });
    assert.equal(h.value('week'), '60%');
    await h.tick(60000);
    assert.equal(h.requests[3].init.headers.get('authorization'), 'Bearer synthetic-newest');
    assert.equal(h.requests[3].init.headers.get('chatgpt-account-id'), null);
});

test('malformed unscoped responses do not replace the current account or clear its reading', async t => {
    const h = setup(t); await h.tick(100);
    await h.respond(0, { ...pro(), account_id: 'account-a' });
    h.pageFetch(); await h.respond(1, { account_id: 'account-b', rate_limit: null });
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /format unavailable/);
    h.pageFetch(); await h.respond(2, { ...pro(60), account_id: 'account-b' });
    assert.equal(h.value('week'), '40%'); assert.equal(h.status(), '');
});

test('unrelated header changes do not preserve old authorization after a cookie account switch', async t => {
    const h = setup(t);
    h.pageFetch({ headers: { authorization: 'Bearer synthetic-old', 'chatgpt-account-id': 'account-a' } });
    await h.tick(100); await h.respond(0, { ...pro(), account_id: 'account-a' });
    h.pageFetch();
    h.window.fetch('/backend-api/example', { headers: { originator: 'synthetic-new-originator' } });
    await h.respond(1, { ...pro(40), account_id: 'account-b' });
    await h.tick(60000);
    assert.equal(h.requests[3].init.headers.get('authorization'), null);
    assert.equal(h.requests[3].init.headers.get('chatgpt-account-id'), null);
    assert.equal(h.requests[3].init.headers.get('originator'), 'synthetic-new-originator');
});

test('invalid absolute reset times fall back to valid relative reset times', async t => {
    const h = setup(t); await h.tick(100);
    for (const [index, resetAt] of [Number.MAX_VALUE, 9e12, -1].entries()) {
        if (index) {h.pageFetch();}
        const data = pro();
        data.rate_limit.primary_window.reset_at = resetAt;
        data.rate_limit.primary_window.reset_after_seconds = 3600;
        await h.respond(index, data);
        assert.equal(h.gauge('week').querySelector('.name').textContent, 'Weekly · 1h 0m');
        assert.equal(h.value('week'), '80%');
    }
});

test('out-of-window timestamps cannot generate implausible countdowns', async t => {
    const h = setup(t); await h.tick(100);
    const week = h.gauge('week').querySelector('.name');
    const data = pro(25);
    data.rate_limit.primary_window.reset_at = h.now() + 3600000;
    data.rate_limit.primary_window.reset_after_seconds = 3600;
    await h.respond(0, data);
    assert.equal(week.textContent, 'Weekly · 1h 0m');
    for (const seconds of [-1, 604801, Number.MAX_VALUE]) {
        h.pageFetch();
        data.rate_limit.primary_window.reset_after_seconds = seconds;
        await h.respond(h.requests.length - 1, data);
        assert.equal(week.textContent, 'Weekly');
        assert.equal(h.value('week'), '75%');
    }
    data.rate_limit.primary_window.reset_at = h.now() / 1000 + 300;
    h.pageFetch(); await h.respond(h.requests.length - 1, data);
    assert.equal(week.textContent, 'Weekly · 5m');
});

for (const mode of ['fetching', 'offline', 'server backoff']) {
    test(`reset clears the percentage at its deadline while ${mode}`, async t => {
        const h = setup(t); await h.tick(100);
        const data = plus(85);
        data.rate_limit.primary_window.reset_after_seconds = 1;
        await h.respond(0, data);
        if (mode === 'offline') {await h.connection(false);}
        if (mode === 'server backoff') {
            h.pageFetch(); await h.respond(1, {}, 429, { 'retry-after': '90' });
        }
        await h.tick(999);
        assert.equal(h.value('session'), '15%');
        await h.tick(1);
        assert.equal(h.value('session'), '—');
        assert.equal(h.value('week'), '15%');
        assert.equal(h.gauge('session').querySelector('.track').hasAttribute('aria-valuenow'), false);
        assert.match(h.document.getElementById('usage-expanded').title, /Session: unavailable/);
        assert.equal(h.requests.filter(request => request.init.cache === 'no-store').length, mode === 'fetching' ? 2 : 1);
    });
}

test('unusable reset times omit the countdown and preserve automatic polling', async t => {
    const h = setup(t); await h.tick(100); const data = pro();
    data.rate_limit.primary_window.reset_at = Number.MAX_VALUE;
    data.rate_limit.primary_window.reset_after_seconds = Number.MAX_VALUE;
    await h.respond(0, data);
    assert.equal(h.gauge('week').querySelector('.name').textContent, 'Weekly');
    assert.equal(h.value('week'), '80%');
    assert.doesNotMatch(h.document.getElementById('usage-expanded').title, /Infinity|NaN/);
    await h.tick(60000); assert.equal(h.requests.length, 2);
});

test('streamed messages and unrelated identity changes cause no sidebar subtree searches', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro()); await h.tick(100);
    h.watchGauges(); const chat = h.document.getElementById('chat-a');
    const before = { ...h.stats };
    for (let i = 0; i < 100; i++) {
        const paragraph = h.document.createElement('p');
        const span = h.document.createElement('span'); span.textContent = 'Streamed text';
        paragraph.append(span); chat.append(paragraph);
        paragraph.id = 'message-' + i; paragraph.setAttribute('aria-label', 'Message');
    }
    await h.tick(100);
    assert.deepEqual(h.stats, before);
});

test('Plus, Pro, swapped windows and explicit absence', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, plus(35));
    assert.equal(h.value('session'), '65%'); assert.equal(h.value('week'), '65%');
    h.pageFetch(); await h.respond(1, pro(12));
    assert.equal(h.gauge('session').hidden, true); assert.equal(h.value('week'), '88%');
    h.pageFetch(); await h.respond(2, { rate_limit: { primary_window: windowData(604800, 40), secondary_window: windowData(18000, 10) } });
    assert.equal(h.value('session'), '90%'); assert.equal(h.gauge('session').hidden, false);
    h.pageFetch(); await h.respond(3, { rate_limit: { primary_window: null, secondary_window: null } });
    assert.equal(h.gauge('session').hidden, true); assert.equal(h.gauge('week').hidden, true);
    assert.equal(h.status(), 'No usage limits reported');
});

test('older app result cannot overwrite a newer script result', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, plus());
    h.pageFetch(); // Held longer than the bounded wait for app requests.
    await h.tick(60000); assert.equal(h.requests.length, 3);
    await h.respond(2, plus(30)); await h.respond(1, plus(20));
    assert.equal(h.value('week'), '70%');
});

test('older script result and error cannot overwrite a newer app result', async t => {
    const h = setup(t); await h.tick(100);
    h.pageFetch(); await h.respond(1, pro(25)); await h.respond(0, {}, 401);
    assert.equal(h.value('week'), '75%'); assert.equal(h.status(), '');
});

test('requests reuse fresh app readings and wait for an in-flight app request', async t => {
    const h = setup(t); h.pageFetch(); await h.tick(100);
    assert.equal(h.requests.length, 1);
    await h.respond(0, pro()); await h.tick(59999); assert.equal(h.requests.length, 1);
    await h.tick(1); assert.equal(h.requests.length, 2);
});

test('in-flight app response wait is bounded', async t => {
    const h = setup(t); h.pageFetch(); await h.tick(14999); assert.equal(h.requests.length, 1);
    await h.tick(1); assert.equal(h.requests.length, 2);
    await h.respond(1, pro()); await h.respond(0, pro(10));
    assert.equal(h.value('week'), '80%');
});

test('mounting and credential changes do not poll in hidden or offline tabs', async t => {
    const h = setup(t, { hidden: true }); await h.tick(100);
    h.window.fetch('/backend-api/example', { headers: { authorization: 'Bearer synthetic-test' } });
    await h.tick(60000); assert.equal(h.requests.length, 1);
    await h.connection(false); await h.visibility(false); await h.tick(100);
    assert.equal(h.requests.length, 1);
    await h.connection(true); assert.equal(h.requests.length, 2);
    await h.respond(1, pro());
    await h.visibility(true); await h.tick(120000); assert.equal(h.requests.length, 2);
    await h.visibility(false); assert.equal(h.requests.length, 3);
});

test('focus and remount reuse a recent successful response', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    h.window.dispatchEvent(new h.window.Event('focus'));
    h.document.getElementById('tm-work-usage-gauges').remove(); await h.tick(200);
    assert.ok(h.gauge('week')); assert.equal(h.requests.length, 1);
});

test('HTTP failures retain data, honor Retry-After and progressively back off', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    await h.tick(60000); await h.respond(1, {}, 429, { 'retry-after': '180' });
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /429/);
    await h.tick(179999); assert.equal(h.requests.length, 2);
    await h.tick(1); assert.equal(h.requests.length, 3);
    await h.respond(2, {}, 503); await h.tick(119999); assert.equal(h.requests.length, 3);
    await h.tick(1); assert.equal(h.requests.length, 4);
    await h.respond(3, pro(30)); await h.tick(60000); assert.equal(h.requests.length, 5);
});

test('Retry-After HTTP-date is respected', async t => {
    const h = setup(t); await h.tick(100);
    const until = new Date(h.now() + 300000).toUTCString();
    await h.respond(0, {}, 429, { 'retry-after': until });
    await h.tick(299000); assert.equal(h.requests.length, 1);
    await h.tick(1000); assert.equal(h.requests.length, 2);
});

test('very long Retry-After values do not overflow into immediate retry loops', async t => {
    const h = setup(t); await h.tick(100);
    await h.respond(0, {}, 429, { 'retry-after': '3000000' });
    await h.tick(86400000); assert.equal(h.requests.length, 1);
});

test('fresh sign-in headers allow recovery from an authentication failure', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, {}, 401);
    const init = { headers: { authorization: 'Bearer synthetic-test', 'chatgpt-account-id': 'synthetic-account' } };
    const promise = h.window.fetch('/backend-api/example', init);
    assert.equal(promise, h.requests[1].promise); assert.equal(h.requests[1].init, init);
    await h.tick(); assert.equal(h.requests.length, 3);
    assert.equal(h.requests[2].init.headers.get('authorization'), 'Bearer synthetic-test');
    await h.respond(2, { ...pro(), account_id: 'synthetic-account' });
    assert.equal(h.status(), ''); assert.equal(h.value('week'), '80%');
});

test('no native sidebar Usage control means no gauge polling; other fetches retain their behavior', async t => {
    const h = setup(t, { html: '<p>No composer on this page</p>' });
    await h.tick(120000); assert.equal(h.requests.length, 0);
    const init = { method: 'POST', body: 'example' };
    const promise = h.window.fetch('/backend-api/example', init);
    assert.equal(promise, h.requests[0].promise); assert.equal(h.requests[0].init, init);
    await h.respond(0, { example: true });
    assert.deepEqual(await (await promise).json(), { example: true });
});

test('request timeout recovers automatically', async t => {
    const h = setup(t); await h.tick(15100);
    assert.equal(h.requests[0].init.signal.aborted, true);
    assert.match(h.status(), /retrying/);
    await h.tick(60000); assert.equal(h.requests.length, 2);
    await h.respond(1, pro()); assert.equal(h.value('week'), '80%');
});

test('missing, malformed, duplicate and unknown windows are not treated as absent', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, plus());
    h.pageFetch(); await h.respond(1, { rate_limit: { primary_window: windowData(18000, null), secondary_window: windowData(604800, 30) } });
    assert.equal(h.gauge('session').hidden, false); assert.equal(h.value('session'), '—');
    assert.equal(h.value('week'), '70%'); assert.match(h.status(), /Session unavailable/);
    h.pageFetch(); await h.respond(2, { rate_limit: { secondary_window: windowData(604800, 40) } });
    assert.equal(h.gauge('session').hidden, false); assert.match(h.status(), /format unavailable/);
    h.pageFetch(); await h.respond(3, { rate_limit: { primary_window: windowData(86400), secondary_window: windowData(604800) } });
    assert.match(h.status(), /Unsupported usage window/); assert.equal(h.gauge('session').hidden, false);
    h.pageFetch(); await h.respond(4, { rate_limit: { primary_window: windowData(604800), secondary_window: windowData(604800, 90) } });
    assert.equal(h.value('week'), '—'); assert.match(h.status(), /Weekly unavailable/);
});

test('invalid JSON or top-level data leaves last known usage visible with an error', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    h.pageFetch(); await h.respond(1, new Error('Invalid JSON'));
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /format unavailable/);
    h.pageFetch(); await h.respond(2, null);
    assert.equal(h.value('week'), '80%'); assert.match(h.status(), /format unavailable/);
});

test('zero remaining is valid; expired windows refresh and never assume a full allowance', async t => {
    const h = setup(t); await h.tick(100);
    await h.respond(0, { rate_limit: { primary_window: windowData(604800, 100, 10), secondary_window: null } });
    assert.equal(h.value('week'), '0%');
    await h.tick(10000); assert.equal(h.requests.length, 2);
    await h.respond(1, { rate_limit: { primary_window: windowData(604800, 100, 0), secondary_window: null } });
    assert.equal(h.value('week'), '—'); assert.match(h.status(), /Reset pending/);
    await h.tick(30000); assert.equal(h.requests.length, 3);
});

test('switching accounts rejects old responses and clears previous usage', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, { ...pro(), account_id: 'account-a' });
    h.pageFetch({ headers: { 'chatgpt-account-id': 'account-a' } });
    h.pageFetch({ headers: { 'chatgpt-account-id': 'account-b' } });
    await h.respond(2, { ...pro(40), account_id: 'account-b' });
    await h.respond(1, { ...pro(1), account_id: 'account-a' });
    assert.equal(h.value('week'), '60%');
});

test('chat replacement never moves gauges out of the sidebar', async t => {
    const h = setup(t);
    await h.tick(100); await h.respond(0, pro());
    const host = () => h.document.getElementById('tm-work-usage-gauges');
    assert.equal(host().parentElement.id, 'usage-expanded');
    h.document.getElementById('chat-a').remove();
    h.document.body.insertAdjacentHTML('beforeend', workForm('chat-c')); await h.tick(100);
    assert.equal(host().parentElement.id, 'usage-expanded'); assert.equal(h.requests.length, 1);
    assert.equal(h.document.getElementById('chat-c').querySelector('#tm-work-usage-gauges'), null);
});

test('inert and native control identity changes are detected', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    const wrap = h.document.querySelector('[data-sidebar-navigation-root]');
    wrap.setAttribute('inert', ''); await h.tick(100); assert.equal(h.gauge('week'), undefined);
    wrap.removeAttribute('inert'); await h.tick(100); assert.equal(h.value('week'), '80%');
    const button = h.document.getElementById('usage-expanded');
    button.setAttribute('aria-label', 'Something else'); await h.tick(100); assert.equal(h.gauge('week'), undefined);
    assert.equal(button.hasAttribute('data-tm-work-usage'), false);
    button.setAttribute('aria-label', 'Usage'); await h.tick(100); assert.equal(h.value('week'), '80%');
});

test('unrelated mutations cause no document scans or gauge writes; unchanged countdowns do not redraw', async t => {
    const h = setup(t, { html: '<aside id="unrelated"></aside>' + sidebar() + workForm('chat-a') });
    await h.tick(100); await h.respond(0, pro()); h.watchGauges();
    const before = { ...h.stats };
    for (let i = 0; i < 100; i++) {
        h.document.getElementById('unrelated').className = 'state-' + i;
        await h.tick(10);
    }
    assert.deepEqual(h.stats, before);
    await h.tick(14000); assert.equal(h.stats.gaugeMutations, 0);
});

