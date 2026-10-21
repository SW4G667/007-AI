'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const policy = require('../src/functions/productHostPolicy');

test('produtos oficiais vão apenas ao host e runtime compatíveis', () => {
  assert.deepEqual(policy.route('valtrex-sallers', {}, 'python'), {
    profile: 'sales', provider: 'enzonic', language: 'python',
  });
  assert.deepEqual(policy.route('valtrex-buxx', {}, 'javascript'), {
    profile: 'robux', provider: 'xsystem', language: 'javascript',
  });
  assert.equal(policy.route('produto-generico', {}, 'python'), null);
  assert.throws(() => policy.route('valtrex-buxx', {}, 'python'),
    error => error.code === 'HOST_PRODUCT_RUNTIME_MISMATCH');
});

test('identificadores antigos do catálogo conservam a mesma rota', () => {
  assert.equal(policy.route('safe-vendas', {}, 'python').provider, 'enzonic');
  assert.equal(policy.route('safe-robux', {}, 'javascript').provider, 'xsystem');
});
