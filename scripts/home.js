/* global hexo */
'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Keep the custom view outside NexT so a theme update cannot overwrite it.
hexo.extend.filter.register('before_generate', () => {
  const layout = join(hexo.base_dir, 'layout', 'home.njk');
  hexo.theme.setView('home.njk', readFileSync(layout, 'utf8'));
});

hexo.extend.helper.register('home_content', function () {
  const { posts, tags, data } = this.site;
  const now = Date.now();
  // CI copies README.md into _posts with a 2099 date to pin the profile.
  const latest = posts.toArray()
    .filter(post => post.source !== '_posts/README.md' && post.date <= now)
    .sort((a, b) => b.date - a.date)
    .slice(0, 5)
    .map(post => {
      const categories = post.categories.map(category => category.name);
      const topic = categories.includes('鸿蒙') && categories.includes('Flutter')
        ? '鸿蒙 · Flutter'
        : categories.at(-1) || post.tags.first()?.name;
      return { title: post.title, date: post.date, path: post.path, topic };
    });

  const byName = new Map(tags.map(tag => [tag.name, tag]));
  const columns = [];
  for (const [name, title] of Object.entries(data.home.columns)) {
    const tag = byName.get(name);
    if (!tag) continue;
    const count = tag.posts.length;
    if (count) columns.push({ title, count, path: tag.path });
  }
  return { latest, columns };
});
