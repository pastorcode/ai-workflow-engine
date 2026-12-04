import { lookup, render, scrub } from './template';
import { allowedHost } from './steps';
import { validateWorkflow } from './validate';

describe('template', () => {
  const scope = { trigger: { body: { amount: 5, user: { name: 'Ada' } } }, steps: { a: { output: { tags: ['x'] } } }, secrets: { TOKEN: 'abcd1234' } };
  it('keeps raw types for whole-string placeholders', () => {
    expect(render('{{trigger.body.amount}}', scope)).toBe(5);
    expect(render('{{steps.a.output.tags}}', scope)).toEqual(['x']);
  });
  it('interpolates inside strings and nested objects', () => {
    expect(render({ t: 'Hi {{trigger.body.user.name}}' }, scope)).toEqual({ t: 'Hi Ada' });
  });
  it('blocks prototype access', () => {
    expect(lookup({}, '__proto__.polluted')).toBeUndefined();
    expect(lookup({ a: {} }, 'a.constructor')).toBeUndefined();
  });
  it('scrubs secrets', () => {
    expect(scrub({ h: 'Bearer abcd1234' }, scope.secrets)).toEqual({ h: 'Bearer ***' });
  });
});

describe('allowedHost', () => {
  it('enforces the allowlist and protocol', () => {
    expect(allowedHost('https://api.example.com/x', ['*.example.com'])).toBe(true);
    expect(allowedHost('http://169.254.169.254/', ['*.example.com'])).toBe(false);
    expect(allowedHost('file:///etc/passwd', ['localhost'])).toBe(false);
  });
});

describe('validateWorkflow', () => {
  it('accepts a valid branching workflow', () => {
    expect(validateWorkflow({ name: 'ok', trigger: { type: 'webhook' }, steps: [
      { id: 'c', type: 'condition', config: { onTrue: 'a', onFalse: 'b' } }, { id: 'a', type: 'transform', config: {} }, { id: 'b', type: 'transform', config: {} },
    ] })).toEqual([]);
  });
});
