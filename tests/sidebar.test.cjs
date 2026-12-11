const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, sidebar, usageButton, workForm, pro, plus } = require('./helpers.cjs');
const host = h => h.document.getElementById('tm-work-usage-gauges');
const trigger = (h, compact = false) => h.document.getElementById(compact ? 'usage-rail' : 'usage-expanded');

for (const resize of ['viewport', 'element']) {
    test(`${resize} resize moves gauges when sidebar visibility changes without a DOM mutation`, async t => {
        const h = setup(t, { html: sidebar().replace('display:none', '') });
        const full = trigger(h), rail = trigger(h, true);
        let compact = false;
        // Model media/container-query layout; attributes and styles do not change.
        full.getClientRects = () => compact ? [] : [{}];
        rail.getClientRects = () => compact ? [{}] : [];
        await h.tick(100); await h.respond(0, pro());
        assert.equal(host(h).parentElement, full);
        compact = true;
        if (resize === 'viewport') {
            h.window.dispatchEvent(new h.window.Event('resize'));
            await h.tick(100);
        } else {await h.elementResize(full, rail);}
        assert.equal(host(h).parentElement, rail);
        assert.equal(host(h).hasAttribute('data-compact'), true);
        assert.equal(h.requests.length, 1);
        await h.tick(60000);
        assert.equal(h.requests.length, 2, 'polling continues in the visible rail');
        h.document.getElementById('app-shell-sidebar').remove(); await h.tick(100);
        assert.equal(h.resizeTargetCount(), 0, 'detached controls are no longer observed');
    });
}

test('native descriptions and titles stay synchronized and restore the latest app values', async t => {
    const h = setup(t); const button = trigger(h);
    button.title = 'Original title';
    await h.tick(100); await h.respond(0, pro(1));
    assert.match(button.getAttribute('aria-description'), /99% remaining/);
    button.title = 'Updated native title';
    button.setAttribute('aria-description', 'Updated native description');
    await h.tick(100);
    assert.match(button.title, /99% remaining/);
    assert.match(button.getAttribute('aria-description'), /99% remaining/);
    h.pageFetch(); await h.respond(1, pro(30));
    assert.match(button.getAttribute('aria-description'), /70% remaining/);
    h.pageFetch(); await h.respond(2, { rate_limit: { primary_window: null, secondary_window: null } });
    assert.equal(button.title, 'Updated native title');
    assert.equal(button.getAttribute('aria-description'), 'Updated native description');
    button.removeAttribute('title'); button.removeAttribute('aria-description');
    h.pageFetch(); await h.respond(3, pro(40));
    assert.match(button.getAttribute('aria-description'), /60% remaining/);
    h.document.querySelector('[data-sidebar-navigation-root]').style.display = 'none'; await h.tick(100);
    assert.equal(button.hasAttribute('title'), false);
    assert.equal(button.hasAttribute('aria-description'), false);
});

test('native attribute changes immediately before removal are not overwritten on release', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    const button = trigger(h);
    button.title = 'Latest title'; button.setAttribute('aria-description', 'Latest description');
    h.document.querySelector('[data-sidebar-navigation-root]').style.display = 'none'; await h.tick(100);
    assert.equal(button.title, 'Latest title');
    assert.equal(button.getAttribute('aria-description'), 'Latest description');
});

test('a sidebar that acquires its identity after insertion is discovered', async t => {
    const h = setup(t, { html: sidebar().replace('app-shell-sidebar', 'pending-sidebar') });
    await h.tick(100); assert.equal(h.requests.length, 0);
    h.document.getElementById('pending-sidebar').id = 'app-shell-sidebar';
    await h.tick(100); await h.respond(0, pro());
    assert.equal(host(h).parentElement, trigger(h));
});

test('gauges replace the native visual without replacing the button or its menu handler', async t => {
    const h = setup(t);
    const button = trigger(h);
    const icon = button.firstElementChild;
    let opens = 0;
    button.addEventListener('click', () => {opens++; button.setAttribute('aria-expanded', 'true');});
    await h.tick(100); await h.respond(0, pro(1));
    assert.equal(trigger(h), button);
    assert.equal(host(h).parentElement, button);
    assert.equal(button.hasAttribute('data-tm-work-usage'), true);
    assert.equal(button.querySelector('[data-native-icon]'), icon);
    assert.equal(button.getAttribute('aria-label'), 'Usage');
    assert.equal(button.getAttribute('aria-haspopup'), 'menu');
    assert.match(button.getAttribute('aria-description'), /Weekly: 99% remaining/);
    assert.equal(host(h).shadowRoot.querySelector('a,button'), null, 'no nested interactive controls');
    h.gauge('week').dispatchEvent(new h.window.MouseEvent('click', { bubbles: true, composed: true }));
    assert.equal(opens, 1); assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(h.document.getElementById('chat-a').querySelector('#tm-work-usage-gauges'), null);
});

test('expanded and collapsed controls switch automatically and restore the old icon', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, plus(25));
    const full = trigger(h), rail = trigger(h, true);
    assert.equal(host(h).hasAttribute('data-compact'), false);
    const expandedRoot = h.document.querySelector('[data-sidebar-navigation-root]');
    const railRoot = h.document.querySelector('[data-app-navigation-rail]');
    expandedRoot.style.display = 'none'; railRoot.style.display = '';
    await h.tick(100);
    assert.equal(host(h).parentElement, rail); assert.equal(host(h).hasAttribute('data-compact'), true);
    assert.equal(full.hasAttribute('data-tm-work-usage'), false); assert.equal(full.hasAttribute('title'), false);
    assert.equal(rail.hasAttribute('data-tm-work-usage'), true);
    assert.equal(h.gauge('session').querySelector('.short-name').textContent, 'S');
    assert.equal(h.gauge('week').querySelector('.short-name').textContent, 'W');
    assert.match(rail.title, /Session: 75% remaining/); assert.match(rail.title, /Weekly: 75% remaining/);
    railRoot.style.display = 'none'; expandedRoot.style.display = '';
    await h.tick(100);
    assert.equal(host(h).parentElement, full); assert.equal(host(h).hasAttribute('data-compact'), false);
    assert.equal(rail.hasAttribute('data-tm-work-usage'), false);
    assert.equal(h.requests.length, 1, 'moving does not refetch fresh usage');
});

test('starts collapsed and shows only Weekly for Pro', async t => {
    const h = setup(t, { html: sidebar(true) });
    await h.tick(100); await h.respond(0, pro(0));
    assert.equal(host(h).parentElement, trigger(h, true));
    assert.equal(host(h).hasAttribute('data-compact'), true);
    assert.equal(h.value('week'), '100%'); assert.equal(h.gauge('session').hidden, true);
});

test('no initial replacement for invalid, expired or unknown readings', async t => {
    const h = setup(t); await h.tick(100);
    for (const [i, primary] of [
        { limit_window_seconds: 604800, used_percent: null },
        { limit_window_seconds: 604800, used_percent: 5, reset_after_seconds: 0 },
        { limit_window_seconds: 86400, used_percent: 5 }
    ].entries()) {
        if (i) {h.pageFetch();}
        await h.respond(i, { rate_limit: { primary_window: primary, secondary_window: null } });
        assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), false);
        assert.equal(trigger(h).getAttribute('aria-description'), 'Weekly usage: 80% left');
        assert.equal(host(h).style.display, 'none');
    }
    h.pageFetch(); await h.respond(3, pro(0));
    assert.equal(h.value('week'), '100%');
    assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), true);
});

test('transparent controls and ancestors give way to the visible sidebar', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, plus());
    const full = trigger(h), rail = trigger(h, true);
    const expanded = h.document.querySelector('[data-sidebar-navigation-root]');
    const collapsed = h.document.querySelector('[data-app-navigation-rail]');
    expanded.style.opacity = '0'; collapsed.style.display = '';
    await h.tick(100);
    assert.equal(host(h).parentElement, rail);
    expanded.style.opacity = '1'; rail.style.opacity = '0';
    await h.tick(100);
    assert.equal(host(h).parentElement, full);
    full.style.display = 'none'; rail.style.opacity = '1';
    await h.tick(100);
    assert.equal(host(h).parentElement, rail);
    assert.equal(h.requests.length, 1);
});

test('native icon stays available until data is readable, including initial failures', async t => {
    const h = setup(t); await h.tick(100);
    assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), false);
    assert.equal(host(h).style.display, 'none');
    await h.respond(0, {}, 401);
    assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), false);
    h.pageFetch(); await h.respond(1, pro());
    assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), true);
    h.pageFetch(); await h.respond(2, { rate_limit: { primary_window: null, secondary_window: null } });
    assert.equal(trigger(h).hasAttribute('data-tm-work-usage'), false);
    assert.equal(host(h).style.display, 'none');
});

test('replacement buttons and late sidebar creation mount without touching a composer', async t => {
    const h = setup(t, { html: workForm('chat-a') }); await h.tick(100);
    assert.equal(host(h), null); assert.equal(h.requests.length, 0);
    h.document.body.insertAdjacentHTML('afterbegin', sidebar());
    await h.tick(100); await h.respond(0, pro());
    trigger(h).outerHTML = usageButton('usage-expanded'); await h.tick(100);
    assert.equal(host(h).parentElement, trigger(h)); assert.equal(h.requests.length, 1);
    h.document.getElementById('app-shell-sidebar').remove(); await h.tick(100);
    assert.equal(host(h), null); await h.tick(120000); assert.equal(h.requests.length, 1);
});

test('retains a native title when leaving a control and ignores unrelated Usage buttons', async t => {
    const h = setup(t, { html: usageButton('outside') + sidebar() });
    trigger(h).title = 'Original title';
    await h.tick(100); await h.respond(0, pro());
    const button = trigger(h);
    h.document.querySelector('[data-sidebar-navigation-root]').style.display = 'none';
    await h.tick(100);
    assert.equal(host(h), null); assert.equal(button.title, 'Original title');
    assert.equal(h.document.getElementById('outside').hasAttribute('data-tm-work-usage'), false);
});

test('sidebar stylesheet hides only marked button contents and constrains rail width', async t => {
    const h = setup(t); await h.tick(100); await h.respond(0, pro());
    const rules = [...h.document.getElementById('tm-sidebar-usage-styles').sheet.cssRules];
    const hide = rules.find(r => r.style?.getPropertyValue('display') === 'none');
    assert.equal(trigger(h).querySelector('[data-native-icon]').matches(hide.selectorText), true);
    assert.equal(host(h).matches(hide.selectorText), false);
    assert.equal(trigger(h, true).querySelector('[data-native-icon]').matches(hide.selectorText), false);
    assert.equal(rules.find(r => r.selectorText.includes('[data-app-navigation-rail]')).style.width, '44px');
    assert.equal(rules[0].style.getPropertyValue('aspect-ratio'), 'auto', 'native square icon sizing must not create a tall expanded button');
});
