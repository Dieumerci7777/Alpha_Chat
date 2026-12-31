/* ALPHA FEED UI v3, Instagram style.
   Load AFTER home.js, right before </body>:
   <script src="alpha-feed-ui.js"></script> */
(function () {
  'use strict';
  const P = '#posts-container';
  const css = `
  :root{--ig-like:#ff3040;--ig-blue:#0095f6;--ig-line:#dbdbdb;--ig-card:#fff;--ig-text:#0c0f14;--ig-dim:#737373;
    --ig-ring:conic-gradient(from 210deg,#feda75,#fa7e1e,#d62976,#962fbf,#4f5bd5,#d62976,#feda75)}
  html[data-theme="dark"]{--ig-line:#262626;--ig-card:#000;--ig-text:#f5f5f5;--ig-dim:#a8a8a8}
  ${P}{max-width:470px;margin:0 auto}
  ${P} .ax-post{padding:0!important;margin:0 0 14px!important;border:1px solid var(--ig-line)!important;border-radius:10px!important;
    background:var(--ig-card)!important;box-shadow:none!important;color:var(--ig-text);overflow:visible!important}
  ${P} .ax-post:before{display:none}
  ${P} .ax-head{display:flex;align-items:center;gap:10px;padding:10px 12px}
  .ax-ring{padding:2px;border-radius:50%;background:var(--ig-ring);flex:none}
  .ax-ring .avatar{border:2px solid var(--ig-card);border-radius:50%!important;box-sizing:content-box}
  .ax-who{flex:1;min-width:0;font-size:14px;font-weight:600;line-height:1.25}
  .ax-who small{display:block;font-size:12px;font-weight:400;color:var(--ig-dim)}
  ${P} .ax-head .follow{background:none;border:0;box-shadow:none;padding:4px 6px;color:var(--ig-blue);font-weight:600;font-size:13px}
  ${P} .ax-head .follow.following{color:var(--ig-dim)}
  ${P} .ax-media{margin:0;position:relative}
  ${P} .ax-media .feature-image{margin:0!important;border-radius:0!important;box-shadow:none!important;border:0}
  ${P} .ax-media .media-tile{aspect-ratio:4/5;min-height:0!important;max-height:none!important;background:#000}
  ${P} .ax-media .media-tile img,${P} .ax-media .media-tile video{width:100%;height:100%;object-fit:cover;border-radius:0}
  ${P} .media-dots{padding:9px 0 0}
  ${P} .media-dots .dot.active{background:var(--ig-blue)}
  .ax-burst{position:absolute;left:50%;top:50%;font-size:96px;color:#fff;pointer-events:none;z-index:5;
    filter:drop-shadow(0 6px 18px rgba(0,0,0,.35));animation:axBurst .8s ease forwards}
  @keyframes axBurst{0%{opacity:0;transform:translate(-50%,-50%) scale(.3)}30%{opacity:1;transform:translate(-50%,-50%) scale(1.15)}
    75%{opacity:1;transform:translate(-50%,-50%) scale(1)}100%{opacity:0;transform:translate(-50%,-50%) scale(1)}}
  ${P} .ax-actions{display:flex;gap:2px;padding:6px 6px 0;border:0}
  ${P} .ax-btn{display:grid;place-items:center;width:40px;height:40px;padding:0;border:0;background:none;font-size:0;color:var(--ig-text)}
  ${P} .ax-btn i{font-size:23px}
  ${P} .ax-btn:hover{background:none;opacity:.6}
  ${P} .ax-btn.save{margin-left:auto}
  ${P} .ax-btn.like.on{color:var(--ig-like);background:none}
  ${P} .ax-btn.like.on i{animation:axPop .35s}
  ${P} .ax-btn.save.on{color:var(--ig-text);background:none}
  @keyframes axPop{50%{transform:scale(1.3)}}
  .ax-likes{display:block;padding:2px 14px;font-size:14px;font-weight:600}
  .ax-likes small{font:inherit;color:inherit}
  .ax-body{padding:3px 14px;font-size:14px;line-height:1.5;word-break:break-word}
  .ax-body .tag{color:var(--ig-blue)}
  .ax-link{display:block;padding:3px 14px;background:none;border:0;color:var(--ig-dim);font-size:14px;cursor:pointer}
  .ax-time{padding:2px 14px 10px;font-size:12px;color:var(--ig-dim)}
  .ax-c-list{display:none;max-height:300px;overflow-y:auto;padding:2px 14px}
  .ax-comments.open .ax-c-list{display:block}
  .ax-c-list .comment-bubble{background:none;border:0;padding:0}
  .ax-c-input{display:flex;align-items:center;gap:8px;padding:8px 14px;border-top:1px solid var(--ig-line)}
  ${P} .ax-c-input .comment-input{flex:1;min-width:0;border:0;background:none;padding:6px 0;color:var(--ig-text);font-size:14px}
  .ax-c-send{background:none;border:0;color:var(--ig-blue);font-weight:600;font-size:14px;cursor:pointer}
  .ax-c-send:disabled{opacity:.4}
  .person-avatar{background:var(--ig-ring)!important;outline:0!important;box-shadow:none!important;width:64px;height:64px}
  .person.you .person-avatar{background:var(--ig-line)!important}
  .person-add-badge{background:var(--ig-blue)}
  @media(max-width:480px){${P} .ax-post{border-width:1px 0!important;border-radius:0!important}}
  @media(prefers-reduced-motion:reduce){.ax-burst,${P} .ax-btn.like.on i{animation-duration:.01s}}`;
  const st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  const btn = (cls, icon, label, call) =>
    `<button class="ax-btn ${cls}" aria-label="${label}" onclick="${call}"><i class="${icon}"></i></button>`;

  function card(p) {
    const { text, meta } = decodeMeta(p.content);
    const media = parsePostMedia(p.image_url), id = p.id;
    const poll = meta && meta.kind === 'poll', repost = meta && meta.kind === 'repost';
    const anon = !!p.anonymous, mine = p.uid === CU?.id;
    const name = escapeHtml(anon ? 'Anonymous' : (allUsers[p.uid]?.display_name || p.author || 'User'));
    const liked = (p.liked_by || []).includes(CU?.id), saved = isSaved(id);
    const likes = p.likes || 0, cc = p.comment_count || 0, rp = repostCountFor(id);
    const avatar = anon
      ? '<div class="avatar" style="width:32px;height:32px"><i class="fa-solid fa-user-secret"></i></div>'
      : avatarHTML(p.uid, 32, 11);
    const sub = [repost ? 'Reposted' : '', rp ? plural(rp, 'repost') : ''].filter(Boolean).join(', ');
    const hasMedia = !poll && media.length;
    const body = (text || repost || poll)
      ? `<div class="ax-body">${text ? `${hasMedia ? `<b>${name}</b> ` : ''}${linkify(text)}` : ''}${repost ? renderQuoted(meta) : ''}${poll ? renderPoll(meta) : ''}</div>` : '';

    return `<article class="post ax-post" id="post-${id}">
      <header class="ax-head">
        <div class="ax-ring">${avatar}</div>
        <div class="ax-who">${name}${sub ? `<small>${sub}</small>` : ''}</div>
        ${!mine && !anon && p.uid ? followButtonHTML(p.uid) : ''}
        <div class="more-wrap"><button class="more" aria-label="More options" onclick="togglePostMenu(event,'${id}')"><i class="fa-solid fa-ellipsis"></i></button>
          <div class="more-menu" id="menu-${id}">
            <button onclick="sharePost('${id}')"><i class="fa-solid fa-link"></i> Copy link</button>
            ${mine ? `<button class="danger" onclick="deletePost('${id}')"><i class="fa-solid fa-trash"></i> Delete post</button>` : ''}
          </div></div>
      </header>
      ${hasMedia ? `<div class="ax-media">${renderPostMedia(p)}</div>` : body}
      <div class="ax-actions">
        ${btn('like' + (liked ? ' on' : ''), (liked ? 'fa-solid' : 'fa-regular') + ' fa-heart', 'Like', `quickReact('${id}')`)}
        ${btn('comment', 'fa-regular fa-comment', 'Comment', `focusCommentInput('${id}')`)}
        ${btn('repost', 'fa-solid fa-retweet', 'Repost', `openRepostModal('${id}')`)}
        ${btn('share', 'fa-regular fa-paper-plane', 'Share', `sharePost('${id}')`)}
        ${btn('save' + (saved ? ' on' : ''), (saved ? 'fa-solid' : 'fa-regular') + ' fa-bookmark', 'Save', `toggleSave('${id}')`)}
      </div>
      <div class="ax-likes"><span>${likes}<small> ${likes === 1 ? 'like' : 'likes'}</small></span></div>
      ${hasMedia ? body : ''}
      <div class="ax-comments ${openComments.has(id) ? 'open' : ''}" id="axc-${id}">
        ${cc ? `<button class="ax-link" onclick="toggleComments('${id}')">View ${cc === 1 ? '1 comment' : `all ${cc} comments`}</button>` : ''}
        <div class="ax-c-list" id="comment-list-${id}"></div>
        <div class="ax-time">${relTime(p.created_at)}</div>
        <div class="ax-c-input"><input class="comment-input" id="comment-input-${id}" placeholder="Add a comment…" onkeydown="if(event.key==='Enter'){event.preventDefault();submitComment('${id}')}"><button class="ax-c-send" onclick="submitComment('${id}')">Post</button></div>
      </div>
    </article>`;
  }

  window.renderPosts = function (posts) {
    const el = document.getElementById('posts-container');
    if (!el) return;
    const empty = (t, s) => { el.innerHTML = `<div class="empty-state"><i class="fa-solid fa-camera"></i><div class="et">${t}</div><div class="es">${s}</div></div>`; };
    let list = [...(posts || [])];
    if (!list.length) return empty('Nothing here yet', currentSearchQuery ? 'No posts match your search' : 'Be the first to share something');
    if (currentFeedTab === 'trending') list.sort((a, b) => (b.likes || 0) - (a.likes || 0));
    else if (currentFeedTab === 'recent') list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    else if (currentFeedTab === 'following') { const f = loadFollows(); list = list.filter(p => !p.anonymous && f.includes(p.uid)); }
    else if (currentFeedTab === 'saved') { const s = loadSaved(); list = list.filter(p => s.includes(p.id)); }
    if (!list.length) return currentFeedTab === 'saved'
      ? empty('Nothing saved yet', 'Tap the bookmark on a post to keep it here')
      : empty('No posts yet', 'Follow people to see their posts here');
    const left = list.length - renderLimit;
    el.innerHTML = list.slice(0, renderLimit).map(card).join('') +
      (left > 0 ? `<button class="load-more" onclick="showMorePosts()">Show more posts (${left} left)</button>` : '');
    setupFeedVideoObserver();
    openComments.forEach(id => { if (document.getElementById('comment-list-' + id)) loadComments(id); });
  };

  /* Single tap opens the photo, double tap likes it */
  let timer = null, lastTile = null;
  document.getElementById('posts-container')?.addEventListener('click', e => {
    const tile = e.target.closest('.media-tile');
    if (!tile || e.target.closest('button')) return;
    e.stopPropagation();
    const post = tile.closest('.ax-post'), id = post.id.slice(5);
    if (timer && lastTile === tile) {
      clearTimeout(timer); timer = null;
      const heart = document.createElement('i');
      heart.className = 'fa-solid fa-heart ax-burst';
      post.querySelector('.ax-media').appendChild(heart);
      setTimeout(() => heart.remove(), 850);
      if (!post.querySelector('.ax-btn.like.on')) quickReact(id);
    } else {
      clearTimeout(timer); lastTile = tile;
      timer = setTimeout(() => { timer = null; openLB(id, [...tile.parentNode.children].indexOf(tile)); }, 280);
    }
  }, true);

  if (allPosts.length) window.renderPosts(applyCurrentFilters());
})();