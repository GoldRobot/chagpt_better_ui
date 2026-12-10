const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, sidebar, usageButton, workForm, pro, plus } = require('./helpers.cjs');
const host = h => h.document.getElementById('tm-work-usage-gauges');
const trigger = (h, compact = false) => h.document.getElementById(compact ? 'usage-rail' : 'usage-expanded');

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
    assert.equal(button.getAttribute('aria-description'), 'Weekly usage: 80% left');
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
