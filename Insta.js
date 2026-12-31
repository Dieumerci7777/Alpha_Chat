/* Alphagram photo-first feed. Load AFTER home.js. Replaces renderPosts() and paintLike(). */
(function () {
  'use strict';
  document.body.classList.add('ig');

  const title = document.querySelector('.top-title');
  if (title) title.textContent = 'Alphagram';

  /* the outline version of this icon is not in free Font Awesome */
  const themeBtn = document.getElementById('theme-toggle');
  if (themeBtn) themeBtn.innerHTML = '<i class="fa-solid fa-circle-half-stroke"></i>';

  const heart = liked => `<i class="${liked ? 'fa-solid' : 'fa-regular'} fa-heart"></i>`;
  const likeText = n => `${n.toLocaleString()} ${n === 1 ? 'like' : 'likes'}`;

  window.paintLike = function (id, liked, count) {
    const card = document.getElementById('post-' + id); if (!card) return;
    const btn = card.querySelector('.like');
    btn.classList.toggle('on', liked); btn.innerHTML = heart(liked);
    btn.setAttribute('aria-label', liked ? 'Unlike' : 'Like');
    card.querySelector('.ig-likes').textContent = likeText(count);
  };

  function postHTML(p) {
    const { text, meta } = decodeMeta(p.content);
    const media = parsePostMedia(p.image_url);
    const id = p.id, anon = !!p.anonymous;
    const isPoll = meta && meta.kind === 'poll', isRepost = meta && meta.kind === 'repost';
    const showMedia = !isPoll && media.length > 0;
    const mine = p.uid === CU?.id, liked = (p.liked_by || []).includes(CU?.id), saved = isSaved(id);
    const name = escapeHtml(anon ? 'Anonymous' : (allUsers[p.uid]?.display_name || p.author || 'User'));
    const cc = p.comment_count || 0, rp = repostCountFor(id), open = openComments.has(id);
    const avatar = anon
      ? '<div class="avatar" style="width:34px;height:34px"><i class="fa-solid fa-user-secret"></i></div>'
      : avatarHTML(p.uid, 34, 12);
    const sub = [isRepost ? 'Reposted' : '', p.mood ? p.mood.replace('fa-', '').replace('-', ' ') : ''].filter(Boolean).join(' · ');

    return `<article class="post ig-post ${open ? 'open' : ''}" id="post-${id}">
      <div class="ig-head">
        ${avatar}
        <div class="ig-who"><b>${name}</b> <span>· ${relTime(p.created_at).replace(' ago', '')}</span>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</div>
        ${!mine && !anon && p.uid ? followButtonHTML(p.uid) : ''}
        <div class="more-wrap"><button class="more" aria-label="More options" onclick="togglePostMenu(event,'${id}')"><i class="fa-solid fa-ellipsis"></i></button>
          <div class="more-menu" id="menu-${id}">
            <button onclick="sharePost('${id}')"><i class="fa-solid fa-link"></i> Copy link</button>
            <button onclick="toggleSave('${id}')"><i class="fa-solid fa-bookmark"></i> ${saved ? 'Remove from saved' : 'Save post'}</button>
            ${mine ? `<button class="danger" onclick="deletePost('${id}')"><i class="fa-solid fa-trash"></i> Delete post</button>` : ''}
          </div></div>
      </div>

      ${showMedia ? `<div class="ig-media">${renderPostMedia(p)}<div class="ig-burst"><i class="fa-solid fa-heart"></i></div></div>` : ''}
      ${!showMedia && text ? `<div class="ig-text-only">${linkify(text)}</div>` : ''}
      ${isRepost ? renderQuoted(meta) : ''}
      ${isPoll ? renderPoll(meta) : ''}

      <div class="ig-actions">
        <button class="like ${liked ? 'on' : ''}" aria-label="${liked ? 'Unlike' : 'Like'}" onclick="quickReact('${id}')">${heart(liked)}</button>
        <button aria-label="Comment" onclick="focusCommentInput('${id}')"><i class="fa-regular fa-comment"></i></button>
        <button aria-label="Repost" onclick="openRepostModal('${id}')"><i class="fa-solid fa-retweet"></i></button>
        <button aria-label="Share" onclick="sharePost('${id}')"><i class="fa-regular fa-paper-plane"></i></button>
        <button class="save" aria-label="${saved ? 'Remove from saved' : 'Save'}" onclick="toggleSave('${id}')"><i class="${saved ? 'fa-solid' : 'fa-regular'} fa-bookmark"></i></button>
      </div>
      <div class="ig-line"><span class="ig-likes">${likeText(p.likes || 0)}</span>${rp ? ` · ${plural(rp, 'repost')}` : ''}</div>
      ${showMedia && text ? `<div class="ig-line"><b>${name}</b> ${linkify(text)}</div>` : ''}
      ${cc ? `<div class="ig-line ig-muted" onclick="toggleComments('${id}')">View ${cc === 1 ? '1 comment' : `all ${cc} comments`}</div>` : ''}
      <div class="ig-comments" id="comment-list-${id}"></div>
      <div class="ig-add">
        <input class="comment-input" id="comment-input-${id}" placeholder="Add a comment…" onkeydown="if(event.key==='Enter'){event.preventDefault();submitComment('${id}')}">
        <button onclick="submitComment('${id}')">Post</button>
      </div>
    </article>`;
  }

  /* one tap opens the photo, two taps like it */
  function bindTaps(card) {
    const id = card.id.slice(5);
    card.querySelectorAll('.media-tile').forEach((tile, i) => {
      let timer = null;
      tile.onclick = e => {
        if (e.target.closest('button')) return;
        if (timer) {
          clearTimeout(timer); timer = null;
          const burst = card.querySelector('.ig-burst');
          burst.classList.remove('go'); void burst.offsetWidth; burst.classList.add('go');
          const p = allPosts.find(x => String(x.id) === id);
          if (p && !(p.liked_by || []).includes(CU?.id)) quickReact(id);
        } else timer = setTimeout(() => { timer = null; openLB(id, i); }, 260);
      };
    });
  }

  window.renderPosts = function (posts) {
    const el = document.getElementById('posts-container'); if (!el) return;
    const empty = (icon, head, sub) => { el.innerHTML = `<div class="empty-state"><i class="fa-solid ${icon}"></i><div class="et">${head}</div><div class="es">${sub}</div></div>`; };
    let list = [...(posts || [])];
    if (!list.length) return empty('fa-camera', 'Nothing here yet', currentSearchQuery ? 'No posts match your search' : 'Be the first to share something');
    if (currentFeedTab === 'trending') list.sort((a, b) => (b.likes || 0) - (a.likes || 0));
    else if (currentFeedTab === 'recent') list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    else if (currentFeedTab === 'following') {
      const f = loadFollows(); list = list.filter(p => !p.anonymous && f.includes(p.uid));
      if (!list.length) return empty('fa-users', 'No posts yet', 'Follow people to see their posts here');
    } else if (currentFeedTab === 'saved') {
      const s = loadSaved(); list = list.filter(p => s.includes(p.id));
      if (!list.length) return empty('fa-bookmark', 'Nothing saved yet', 'Tap the bookmark on any post to keep it here');
    }
    const total = list.length;
    el.innerHTML = list.slice(0, renderLimit).map(postHTML).join('') +
      (total > renderLimit ? `<button class="load-more" onclick="showMorePosts()">Show more posts (${total - renderLimit} left)</button>` : '');
    el.querySelectorAll('.ig-post').forEach(bindTaps);
    setupFeedVideoObserver();
    openComments.forEach(id => { if (document.getElementById('comment-list-' + id)) loadComments(id); });
  };

  window.toggleComments = function (id) {
    const card = document.getElementById('post-' + id); if (!card) return;
    if (card.classList.toggle('open')) { openComments.add(id); loadComments(id); } else openComments.delete(id);
  };
  window.focusCommentInput = function (id) {
    const card = document.getElementById('post-' + id);
    if (card && !card.classList.contains('open')) toggleComments(id);
    document.getElementById('comment-input-' + id)?.focus();
  };

  if (allPosts.length) renderPosts(applyCurrentFilters());
})();