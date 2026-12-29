import assert from 'node:assert/strict';

// Every value below is synthetic. Compare each row with its source tuple,
// including duplicate posts and the same account in different contexts.
export async function checkAccuracy(context, check) {
  for (const modern of [false, true]) {
    const page = await context.newPage();
    const viewer = 'matrix_owner';
    const url = 'https://x.com/home';
    const time = Math.floor(Date.now()/1000)*1000 - 60000;
    const source = [
      ['301','writer_x',123,901], ['302','reply_x',234,902], ['303','reply_x',234,903],
      ['304','boost_x',345,904], ['301','writer_x',123,901], ['305','long_x',456,905],
      ['306','note_x',567,906]
    ];
    const quoted = ['307','reply_x',234,907];
    const replacement = ['308','fresh_x',678,908];
    function record([id,handle,followers,views]) {
      const fields = {full_text:'Sample '+id};
      return {__typename:'Tweet', rest_id:id, views:{count:String(views),state:'EnabledWithCount'},
        core:{user_results:{result:{core:{screen_name:handle}, relationship_counts:{followers}}}},
        ...(modern ? { details:{...fields,created_at_ms:time} } : { legacy:{...fields,created_at:new Date(time).toISOString()} }),
        ...(id==='301'?{quoted_status_result:{result:record(quoted)}}:{}),
        ...(id==='304'?{retweeted_status_result:{result:record(quoted)}}:{}),
        ...(id==='305'?{note_tweet:{note_tweet_results:{result:{text:'Long '.repeat(500)}}}}:{}),
        ...(id==='306'?{card:{title:'Mock card'},birdwatch_pivot:{note_id:'509'}}:{})};
    }
    const row = ([id,handle],i) => {
      const author = '<a class="who" href="/'+handle+'">@'+handle+'</a>';
      const href = '/'+handle+'/status/'+id;
      const header = modern
        ? '<div id="p'+i+'-author">'+author+'</div><a class="when" id="p'+i+'-time" href="'+href+'">1m</a>'
        : '<div data-testid="User-Name">'+author+'<a class="when" href="'+href+'"><time>1m</time></a></div>';
      const quote = modern
        ? '<div role="link" data-slot="embedded-tweet-frame" data-href="/reply_x/status/307"><article><div><div><div data-anchor-to-hovered-child><span>@reply_x</span></div><span data-base-ui-tooltip-trigger>1m</span></div></div></article></div>'
        : '<div role="link"><div data-testid="User-Name"><div>Quoted</div><div><span>@reply_x</span><span><time datetime="'+new Date(Math.floor(time/1000)*1000).toISOString()+'">1m</time></span></div></div></div>';
      return `<li data-index="${i}" data-key="${id}"><div data-href="${href}"><article>
        <div><div class="@container/post">${header}<button ${modern?'aria-label="More" data-slot="xds-menu-trigger"':'data-testid="caret"'}>…</button></div></div>
        <p>${id==='305'?'Long '.repeat(400):'Body'}</p>${id==='301'?quote:''}
        ${id==='306'?'<aside><a href="/decoy/status/909">Community note</a></aside>':''}
        <div role="group"><div data-engagement-action="like"><button data-testid="like">Like</button></div></div>
        </article></div></li>`;
    };
    const body = '<!doctype html><meta charset="utf-8"><nav><a aria-label="Profile" data-testid="AppTabBar_Profile_Link" href="/'+viewer+'">Me</a></nav><main><ul data-virtualized>'+source.map(row).join('')+'</ul></main>';
    const list = {id_str:'309',name:'VIP',mode:'Private',pinning:true,user_results:{result:{core:{screen_name:viewer}}}};
    await page.route(url,route=>route.fulfill({contentType:'text/html',body}));
    const responses = {
      PinnedTimelines:{pinned_timelines:{pinned_timelines:[{__typename:'ListPinnedTimeline',list}]}},
      ListMembers:{entries:[{__typename:'TimelineUser',user_results:{result:{core:{screen_name:'writer_x'}}}}]},
      HomeTimeline:source.map(record), TweetDetail:record(replacement)
    };
    await page.route('https://x.com/i/api/graphql/matrix/**', route => {
      const op=new URL(route.request().url()).pathname.split('/').at(-1);
      return route.fulfill({json:{data:responses[op]}});
    });
    await page.goto(url);
    const receive=op=>page.evaluate(op=>fetch('/i/api/graphql/matrix/'+op+'?variables='+encodeURIComponent(JSON.stringify({listId:'309'}))).then(r=>r.json()).then(()=>true),op);
    for(const op of ['PinnedTimelines','ListMembers','HomeTimeline']) await receive(op);
    await page.waitForFunction(()=>document.querySelectorAll('[data-xfc-velocity]').length===9
      && document.querySelectorAll('article[data-xfc-special-follow-post]').length===2,null,{timeout:5000});
    const read=()=>page.evaluate(()=>[...document.querySelectorAll('li[data-key]')].map(li=>{
      const article=li.querySelector('article');
      const card=article.querySelector('[data-xfc-layout="card"]');
      const star=article.querySelector('[data-xfc-special-follow]');
      const quote=article.querySelector('[role=link]');
      return {post:article.querySelector('.when').pathname.split('/').at(-1),handle:card?.dataset.xfcHandle,
        followers:card?.querySelector('[data-xfc-count]').textContent,
        total:article.querySelector('[data-xfc-views]')?.textContent,
        rate:[...article.querySelectorAll('[data-xfc-velocity]')].find(n=>!quote?.contains(n))?.textContent,
        starred:star?.ariaPressed==='true',starHandle:star?.dataset.xfcHandle,highlight:article.hasAttribute('data-xfc-special-follow-post'),
        quote:quote?[quote.querySelector('[data-xfc-inline-profile]')?.dataset.xfcHandle,quote.querySelector('[data-xfc-count]')?.textContent,
          quote.querySelector('[data-xfc-velocity]')?.title.split('：')[1]?.split('\n')[0]]:null};
    }));
    function expected([post,handle,count,total]){
      return {post,handle,followers:String(count),total:String(total),rate:(total*10).toLocaleString('zh-CN')+'/小时',
        starred:handle==='writer_x',starHandle:handle,highlight:handle==='writer_x',quote:post==='301'?['reply_x','234','907']:null};
    }
    assert.deepEqual(await read(),source.map(expected));
    await page.evaluate(()=>{
      const li=document.querySelector('li');window.original=li.querySelector('article');
      li.dataset.key='308';
      li.firstElementChild.dataset.href='/fresh_x/status/308';
      li.querySelector('.who').href='/fresh_x';li.querySelector('.who').textContent='@fresh_x';
      li.querySelector('.when').href='/fresh_x/status/308';
      li.querySelector('[role=link]').remove();
    });
    await page.waitForFunction(()=>!window.original.querySelector('[data-xfc-inline-profile],[data-xfc-views],[data-xfc-velocity]')
      && !window.original.hasAttribute('data-xfc-special-follow-post'),null,{timeout:3000});
    const pending=(await read())[0];
    assert.equal(pending.starred,false);assert.equal(pending.starHandle,'fresh_x');
    await receive('TweetDetail');
    await page.waitForFunction(()=>window.original.querySelector('[data-xfc-views]')?.textContent==='908'
      && window.original.querySelector('[data-xfc-count]')?.textContent==='678');
    assert.equal(await page.evaluate(()=>window.original===document.querySelector('li article')),true);
    assert.deepEqual(await read(),[replacement,...source.slice(1)].map(expected));
    // Hold an earlier request open until the later response is on screen.
    const latest = ['308','fresh_x',707,987];
    let release;
    const held = new Promise(resolve=>{ release=resolve; });
    await page.route('https://x.com/i/api/graphql/matrix/Stale',async route=>{
      await held;
      await route.fulfill({json:{data:record(replacement)}});
    });
    const pendingRequest = page.waitForRequest('https://x.com/i/api/graphql/matrix/Stale');
    await page.evaluate(()=>{window.late=fetch('/i/api/graphql/matrix/Stale').then(r=>r.json());});
    await pendingRequest;
    responses.TweetDetail=record(latest);
    await receive('TweetDetail');
    await page.waitForFunction(()=>window.original.querySelector('[data-xfc-views]')?.textContent==='987'
      && window.original.querySelector('[data-xfc-count]')?.textContent==='707');
    release();
    await page.evaluate(async()=>{
      await window.late;
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    });
    assert.deepEqual(await read(),[latest,...source.slice(1)].map(expected));
    await page.close();
    check('order-'+(modern?'new':'old'),'Delayed response cannot roll back the newer count, total or rate on a reused article');
    check('accuracy-'+(modern?'new':'old'),'Main, quote and replies, shared authors, repost, duplicate, long text, card, pending and reused row checked against source');
  }
}
