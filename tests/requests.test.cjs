const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, plus, pro, windowData } = require('./helpers.cjs');

const accountA = { 'chatgpt-account-id': 'account-a', authorization: 'Bearer test-a' };
const accountB = { authorization: 'Bearer test-b' };

async function signedIn(t) {
    const h = setup(t);
    h.pageFetch({ headers: accountA });
    await h.tick(100);
    await h.respond(0, { ...plus(20), account_id: 'account-a' });
    return h;
}

test('a late successful switch survives a failed fallback with the correct headers', async t => {
    const h = await signedIn(t);
    await h.tick(59000);
    h.pageFetch({ headers: accountB });
    await h.tick(15000);
    const fallback = h.requests[2];
    assert.equal(fallback.init.headers.has('chatgpt-account-id'), false);
    assert.equal(fallback.init.headers.get('authorization'), accountB.authorization);
    await h.respond(2, {}, 403);
    await h.respond(1, { ...pro(65), account_id: 'account-b' });
    assert.equal(h.value('week'), '35%');
    assert.equal(h.gauge('session').hidden, true);
    assert.equal(h.status(), '');
    await h.tick(60000);
    assert.equal(h.requests[3].init.headers.has('chatgpt-account-id'), false);
    assert.equal(h.requests[3].init.headers.get('authorization'), accountB.authorization);
});

test('a failed unscoped request never combines new credentials with the old account', async t => {
    const h = await signedIn(t);
    h.pageFetch({ headers: accountB });
    await h.respond(1, {}, 401);
    await h.tick(60000);
    const headers = h.requests[2].init.headers;
    assert.equal(headers.get('chatgpt-account-id'), 'account-a');
    assert.equal(headers.get('authorization'), accountA.authorization);
    h.window.fetch('/backend-api/example', { headers: accountB });
    await h.respond(2, {}, 401);
    await h.tick();
    const next = h.requests[4].init.headers;
    assert.equal(next.get('authorization'), accountB.authorization);
    assert.equal(next.has('chatgpt-account-id'), false);
});

test('invalid windows cannot commit a different account or its credentials', async t => {
    const h = await signedIn(t);
    const malformed = [
        {},
        { primary_window: windowData(604800, null), secondary_window: null },
        { primary_window: windowData(86400), secondary_window: null },
        { primary_window: windowData(604800), secondary_window: windowData(604800) },
        { primary_window: windowData(604800, 25) }
    ];
    for (const [i, rateLimit] of malformed.entries()) {
        h.pageFetch({ headers: accountB });
        await h.respond(i + 1, { account_id: 'account-b', rate_limit: rateLimit });
        assert.equal(h.value('session'), '80%');
        assert.equal(h.value('week'), '80%');
        assert.match(h.status(), /unavailable|unsupported/i);
    }
    await h.tick(900000);
    const headers = h.requests.at(-1).init.headers;
    assert.equal(headers.get('chatgpt-account-id'), 'account-a');
    assert.equal(headers.get('authorization'), accountA.authorization);
    h.pageFetch({ headers: accountB });
    await h.respond(h.requests.length - 1, { ...pro(40), account_id: 'account-b' });
    assert.equal(h.value('week'), '60%');
    assert.equal(h.gauge('session').hidden, true);
});

test('an aborted page request leaves an earlier automatic reading eligible', async t => {
    const h = setup(t);
    await h.tick(100);
    h.pageFetch();
    h.requests[1].reject(new DOMException('Navigation canceled', 'AbortError'));
    await h.flush();
    await h.respond(0, pro(30));
    assert.equal(h.value('week'), '70%');
    assert.equal(h.status(), '');
    assert.equal(h.document.getElementById('usage-expanded').hasAttribute('data-tm-work-usage'), true);
});

test('canceling an app response while reading JSON does not count as a refresh failure', async t => {
    const h = await signedIn(t);
    h.pageFetch();
    await h.respond(1, Object.assign(new Error('Body canceled'), { name: 'AbortError' }));
    assert.equal(h.status(), '');
    assert.equal(h.value('week'), '80%');
});

test('repeated navigation cancellations with custom reasons leave the next poll on time', async t => {
    const h = await signedIn(t);
    await h.tick(59000);
    for (let i = 0; i < 5; i++) {
        const controller = new AbortController();
        h.pageFetch({ signal: controller.signal });
        controller.abort('Navigation');
        await h.flush();
    }
    assert.equal(h.status(), '');
    await h.tick(1000);
    assert.equal(h.requests.length, 7);
    assert.equal(h.requests.at(-1).init.cache, 'no-store');
});

for (const outcome of ['success', 'failure', 'cancellation']) {
    test(`server retry deadline survives a later app ${outcome}`, async t => {
        const h = setup(t);
        await h.tick(100);
        await h.respond(0, {}, 429, { 'retry-after': '600' });
        await h.tick(1000);
        h.pageFetch();
        if (outcome === 'success') {
            await h.respond(1, pro(35));
            assert.equal(h.value('week'), '65%');
        } else if (outcome === 'failure') {
            await h.respond(1, {}, 503, { 'retry-after': '5' });
        } else {
            h.requests[1].reject(new DOMException('Navigation canceled', 'AbortError'));
            await h.flush();
        }
        await h.visibility(true); await h.visibility(false);
        await h.tick(598999);
        assert.equal(h.requests.length, 2);
        await h.tick(1);
        assert.equal(h.requests.length, 3);
    });
}

test('overlapping app requests cannot postpone fallback indefinitely', async t => {
    const h = setup(t);
    h.pageFetch();
    await h.tick(10000); h.pageFetch();
    await h.tick(4999); assert.equal(h.requests.length, 2);
    await h.tick(1); assert.equal(h.requests.length, 3);
    assert.equal(h.requests[2].init.cache, 'no-store');
});

test('observing a backend request leaves single-use headers for the original fetch', t => {
    const h = setup(t);
    function* once() {yield ['x-check', 'present'];}
    function* pair() {yield 'x-check'; yield 'present';}
    for (const headers of [once(), [pair()], { 'x-check': 'present' }, new Headers({ 'x-check': 'present' })]) {
        const init = { headers };
        const promise = h.window.fetch('/backend-api/example', init);
        const request = h.requests.at(-1);
        assert.equal(promise, request.promise);
        assert.equal(request.init, init);
        assert.equal(new Headers(request.init.headers).get('x-check'), 'present');
    }
});

test('observing requests skips app headers supplied through getters', t => {
    const h = setup(t);
    let reads = 0;
    const init = { get headers() {reads++; return { 'x-check': 'present' };} };
    h.window.fetch('/backend-api/example', init);
    assert.equal(reads, 0, 'the mock fetch only stores its arguments');
    assert.equal(h.requests[0].init.headers['x-check'], 'present');
    assert.equal(reads, 1);
});
