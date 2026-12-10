const test = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers.cjs');

for (const [name, markup, editorSelector] of [
    ['regular', '<form><div id="prompt-textarea" contenteditable="true"><span>Draft</span></div><button id="send" data-testid="send-button">Send</button></form>', '#prompt-textarea'],
    ['Work', '<form data-thread-find-composer><div data-composer-markdown role="textbox" contenteditable="true"><span>Draft</span></div><button id="send" type="submit" aria-label="Send">Send</button></form>', '[contenteditable]']
]) {
    test(`${name}: keyboard events reach the app unchanged without synthetic sends`, t => {
        const h = setup(t, { html: markup });
        const editor = h.document.querySelector(editorSelector);
        const received = [];
        let clicks = 0, submissions = 0;
        for (const type of ['keydown', 'keypress', 'keyup']) {
            h.document.addEventListener(type, event => {received.push(event);});
        }
        h.document.getElementById('send').addEventListener('click', event => {
            event.preventDefault();
            clicks++;
        });
        editor.closest('form').addEventListener('submit', event => {
            event.preventDefault();
            submissions++;
        });

        for (const options of [
            {}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true },
            { ctrlKey: true, shiftKey: true }, { altKey: true },
            { isComposing: true }, { keyCode: 229 }, { ctrlKey: true, repeat: true }
        ]) {
            for (const type of ['keydown', 'keypress', 'keyup']) {
                const event = new h.window.KeyboardEvent(type, {
                    key: 'Enter', code: 'Enter', bubbles: true, cancelable: true, ...options
                });
                editor.querySelector('span').dispatchEvent(event);
                assert.equal(event.defaultPrevented, false);
                assert.equal(received.length, 1);
                assert.equal(received.pop(), event);
            }
        }
        assert.equal(clicks, 0);
        assert.equal(submissions, 0);
        assert.equal(editor.textContent, 'Draft');
    });
}

