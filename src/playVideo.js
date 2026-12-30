// Plays a Bluesky video in the place of the link to it that the sidecar's templates render
// (`a.sidecar-embed-video`, see src/sidecar.html). The videos are HLS streams, which some browsers
// play themselves; hls.js does it in the others.

import Hls from 'hls.js/dist/hls.light.min.mjs';

const HLS_TYPE = 'application/vnd.apple.mpegurl';
export const VIDEO_LINK_SELECTOR = 'a.sidecar-embed-video[data-playlist]';

/**
 * Put a player where the link is and start it. If the video can't be played, the link comes back,
 * without its playlist: a click then opens the post.
 * @param {HTMLAnchorElement} link a `VIDEO_LINK_SELECTOR`
 * @param {object} options
 * @param {() => void} options.onChange called when the size may have changed
 * @returns {() => void} stops loading and playing
 */
export function playVideo(link, { onChange }) {
  const source = link.getAttribute('data-playlist');
  const poster = link.querySelector('img');
  const video = document.createElement('video');
  video.className = 'bsky-nav-video';
  video.controls = true;
  video.playsInline = true;
  video.setAttribute('aria-label', poster?.alt ? `Video: ${poster.alt}` : 'Video');
  if (poster) {
    video.poster = poster.src;
    // Its own size isn't known until it has loaded
    const { width, height } = poster.getBoundingClientRect();
    if (width && height) video.style.aspectRatio = `${width} / ${height}`;
  }
  video.addEventListener('loadedmetadata', onChange);

  let hls = null;
  const stop = () => {
    hls?.destroy();
    hls = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
  const fail = () => {
    if (!video.isConnected) return;
    link.removeAttribute('data-playlist');
    video.replaceWith(link);
    stop();
    onChange();
  };

  link.replaceWith(video);
  if (Hls.isSupported()) {
    // Without a worker, which a page's rules can forbid
    hls = new Hls({ enableWorker: false });
    // Once it has played, each kind of failure gets another try
    const tried = new Set();
    hls.on(Hls.Events.ERROR, (_event, { fatal, type }) => {
      if (!fatal) return;
      const isNetwork = type === Hls.ErrorTypes.NETWORK_ERROR;
      const isRetry = video.currentTime > 0 && !tried.has(type);
      tried.add(type);
      if (isRetry && isNetwork) hls.startLoad();
      else if (isRetry && type === Hls.ErrorTypes.MEDIA_ERROR) {
        const wasPlaying = !video.paused;
        hls.recoverMediaError();
        if (wasPlaying) video.play().catch(() => {});
      } else fail();
    });
    hls.loadSource(source);
    hls.attachMedia(video);
  } else if (video.canPlayType(HLS_TYPE)) {
    video.addEventListener('error', fail);
    video.src = source;
  } else {
    fail();
    return stop;
  }
  // The browser may want another press for that, on the player's own button
  video.play().catch(() => {});
  onChange();
  return stop;
}
