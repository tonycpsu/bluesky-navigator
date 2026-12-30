// The script's own post templates (src/sidecar.html), compiled once for everything that uses them:
// the page handlers and the notification bar, which has none of its own page.

import Handlebars from 'handlebars';
import { formatPost } from './handlers/postFormatting.js';
import templatesHtml from './sidecar.html?raw';

/** The name each template has here, also as a partial, and its id in sidecar.html. */
const TEMPLATE_IDS = {
  repliesTemplate: 'sidecar-replies-template',
  postTemplate: 'sidecar-post-template',
  bodyTemplate: 'sidecar-body-template',
  footerTemplate: 'sidecar-footer-template',
  postCountsTemplate: 'sidecar-post-counts-template',
  imageTemplate: 'sidecar-embed-image-template',
  videoTemplate: 'sidecar-embed-video-template',
  quoteTemplate: 'sidecar-embed-quote-template',
  externalTemplate: 'sidecar-embed-external-template',
  skeletonTemplate: 'sidecar-skeleton-template',
};

let templates = null;

/**
 * The compiled templates by name (see TEMPLATE_IDS): functions of their data that give HTML.
 * @returns {Object<string, (data: object) => string>}
 */
export function sidecarTemplates() {
  if (templates) return templates;
  const source = new window.DOMParser().parseFromString(templatesHtml, 'text/html');
  const handlebars = Handlebars.create();
  templates = {};
  for (const [name, id] of Object.entries(TEMPLATE_IDS)) {
    templates[name] = handlebars.compile(source.getElementById(id).textContent);
    handlebars.registerPartial(name, templates[name]);
  }
  return templates;
}

/**
 * A post as the replies sidecar shows it (`.sidecar-post`), on any page and without a login.
 * @param {object} postView
 * @param {object} [options] as for `formatPost`
 * @returns {string} HTML
 */
export function renderPostHtml(postView, options) {
  return sidecarTemplates().postTemplate(formatPost(postView, options));
}
