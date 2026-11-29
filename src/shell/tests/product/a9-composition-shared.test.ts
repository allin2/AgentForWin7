/**
 * Composition-root rules shared by main.js, desktop-host.js and a9-agent-runtime.js (sibling module
 * layout) and by a9-product-ipc.js and a9-workspace-registry.js (active conversation). Architecture
 * governance batch B4: each rule has one implementation; callers keep their own error text.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const { resolveProductSibling } = require('../../product/a9-package-runtime') as any;
const { activeConversationIdOf } = require('../../product/a9-workspace-registry') as any;

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function layout(files: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'a9-composition-中文 '));
  roots.push(root);
  for (const file of files) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), 'module.exports = {};\n');
  }
  return root;
}

describe('resolveProductSibling', () => {
  it('finds sibling modules in the source tree (src/shell/product -> src/<module>)', () => {
    const root = layout(['src/shell/product/main.js', 'src/core/dist/index.js']);
    expect(resolveProductSibling('core/dist', path.join(root, 'src/shell/product'))).toBe(path.join(root, 'src/core/dist'));
  });

  it('finds sibling modules in the package (resources/app/product -> resources/app/<module>)', () => {
    const root = layout(['resources/app/product/main.js', 'resources/app/state/dist/index.js']);
    expect(resolveProductSibling('state/dist', path.join(root, 'resources/app/product')))
      .toBe(path.join(root, 'resources/app/state/dist'));
  });

  it('prefers the two-level candidate when both exist and returns null when neither exists', () => {
    const root = layout(['a/b/product/main.js', 'a/runner/dist/index.js', 'a/b/runner/dist/index.js']);
    expect(resolveProductSibling('runner/dist', path.join(root, 'a/b/product'))).toBe(path.join(root, 'a/runner/dist'));
    expect(resolveProductSibling('gateway/dist', path.join(root, 'a/b/product'))).toBeNull();
  });

  it('resolves the real source layout used by the product entry points', () => {
    expect(resolveProductSibling('core/dist')).toBe(path.resolve(__dirname, '../../../core/dist'));
  });
});

describe('activeConversationIdOf', () => {
  it('uses the runtime getter without projecting a history page', () => {
    const getSnapshot = jest.fn();
    expect(activeConversationIdOf({ getActiveConversationId: () => 'conv-a', getSnapshot })).toBe('conv-a');
    expect(getSnapshot).not.toHaveBeenCalled();
  });

  it('falls back to a conversation-page snapshot for runtimes without the getter', () => {
    const getSnapshot = jest.fn(() => ({ activeConversationId: 'conv-b' }));
    expect(activeConversationIdOf({ getSnapshot })).toBe('conv-b');
    expect(getSnapshot).toHaveBeenCalledWith({ conversationPage: true });
  });

  it('is the implementation the IPC handler uses', () => {
    const ipc = fs.readFileSync(path.join(__dirname, '../../product/a9-product-ipc.js'), 'utf8');
    expect(ipc).toContain("const { activeConversationIdOf } = require('./a9-workspace-registry');");
    expect(ipc).not.toMatch(/function activeConversationIdOf\b/);
  });
});
