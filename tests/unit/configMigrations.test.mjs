import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrateTopicPosts } from '../../src/configMigrations.js';

test('posts in the topics bar stay below the topic, as many as before', () => {
  for (const count of [1, '2', 5]) {
    const stored = { topicsBar: true, topicsBarPosts: count };
    assert.deepEqual(migrateTopicPosts(stored), {
      topicsBar: true,
      topicsBarPosts: count,
      topicsBarPostsPlace: 'Below the topic',
    });
    assert.deepEqual(stored, { topicsBar: true, topicsBarPosts: count });
  }
});

test('without any there are still none, and the number is that of new settings', () => {
  for (const count of [0, '0', '', 'x', null, -1, 0.5]) {
    assert.deepEqual(migrateTopicPosts({ a: 1, topicsBarPosts: count }), {
      a: 1,
      topicsBarPostsPlace: 'None',
    });
  }
});

test('nothing happens a second time, or without that setting', () => {
  for (const stored of [
    {},
    { topicsBar: true },
    { topicsBarPosts: 3, topicsBarPostsPlace: 'None' },
    { topicsBarPosts: 0, topicsBarPostsPlace: 'Both' },
    null,
    [],
    'x',
  ]) {
    assert.equal(migrateTopicPosts(stored), stored);
  }
});
