import assert from 'node:assert/strict';

export async function checkActionBars(context, check) {
  const issues = [];
  const samples = [];
  const page = await context.newPage();
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0}article{display:flex;flex-direction:column;padding-top:16px}
    .actions{display:flex;align-items:center;width:calc(100% - 64px);max-width:510px}
    .web .actions{height:20px}
    .native{display:flex;flex:1 1 0%;height:36px;align-items:center}
    .web .native{min-width:0}.web .native:last-child{flex:0 0 auto}
    /* X can switch to auto flex bases in very narrow layouts. */
    @media(max-width:360px){
      .web .native[data-engagement-action]{flex-basis:auto}
      .web .native[data-engagement-action] button{width:78px}
    }
    .native button{height:36px;width:36px}
    .head{display:flex;margin-bottom:16px}
    .web .head{container:post / inline-size;width:calc(100% - 80px)}
    .native .like{display:flex;align-items:center;gap:3px;padding:0;border:0;font:13px Arial;white-space:nowrap}
    .like i{width:18px;flex-shrink:0}
    .web .native:last-child{flex-basis:90px}
    </style><nav><a href="/home"></a><a aria-label="Profile" href="/reader">Reader</a></nav>
    <main><div role="tablist"><button role="tab" aria-selected="true">For You</button><button role="tab">Following</button></div></main>`;
  await page.route('https://x.com/home',r=>r.fulfill({contentType:'text/html',body:html}));
  const data=['301','302','303','304','305'].map(id=>({__typename:'Tweet',rest_id:id,views:id==='305'?undefined:{state:'EnabledWithCount',count:'6100'},
    core:{user_results:{result:{core:{screen_name:'writer'},relationship_counts:{followers:37},relationship_perspectives:{following:false}}}},
    legacy:{created_at:new Date(Date.now()-3600000).toISOString(),full_text:'Fixture '+id}}));
  await page.route('https://x.com/i/api/graphql/test/Bars',r=>r.fulfill({json:{data}}));
  await page.goto('https://x.com/home');
  await page.evaluate(()=>{
    for(const [i,key] of ['normal','zero','native','legacy','fresh'].entries()){
      const id=String(301+i),legacy=key==='legacy',href='/writer/status/'+id;
      const link='<a href="/writer">Writer</a>';
      const author=legacy?'<div data-testid="User-Name">'+link+'<a href="'+href+'"><time>1h</time></a></div><button data-testid="caret">More</button>':
        '<div id="r'+id+'-author">'+link+'</div><a id="r'+id+'-time" href="'+href+'">1h</a><button aria-label="More">…</button>';
      const post=document.createElement('article');
      post.id=key;post.className=legacy?'legacy':'web';
      post.innerHTML='<div class="head @container/post">'+author+'</div><div class="actions"'+(key==='zero'?'':' role="group"')+'>'+
        ['reply','retweet','like','bookmark'].map(action=>'<div class="native" '+(legacy?'':'data-engagement-action="'+action+'"')+'><button class="'+action+'" '+(legacy?'data-testid="'+action+'"':'')+'>'+action[0]+'</button></div>').join('')+
        (key==='native'?'<a href="'+href+'/analytics">統計</a>':'')+
        '<span class="native"><button data-slot="xds-menu-trigger" aria-haspopup="menu" data-engagement-action="share">S</button></span></div>';
      if (key !== 'zero') {
        post.querySelector('.like').innerHTML='<i>♡</i><span>'+(key==='normal'?'120.5万':'45.6万')+'</span>';
      }
      document.querySelector('main').append(post);
      const share=post.querySelector('[data-engagement-action="share"]');
      share.onclick=()=>{
        const menu=document.querySelector('[role="menu"]');
        if(menu){menu.remove();share.ariaExpanded='false';return;}
        share.ariaExpanded='true';
        document.body.insertAdjacentHTML('beforeend','<div role="menu"><button role="menuitem">复制链接</button></div>');
      };
    }
  });
  const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))));
  const measure=()=>page.evaluate(()=>Object.fromEntries([...document.querySelectorAll('article')].map(a=>{
    const bar=a.querySelector('.actions');
    const like=bar.querySelector('.like').getBoundingClientRect();
    const v=bar.querySelector('[data-xfc-views]')?.getBoundingClientRect();
    const follow=bar.querySelector('[data-xfc-follow]')?.getBoundingClientRect();
    const count=bar.querySelector('.like span')?.getBoundingClientRect();
    const icon=bar.querySelector('[data-xfc-follow] svg')?.getBoundingClientRect();
    const overlap=!!(count&&icon&&icon.width&&count.right>icon.left&&count.top<icon.bottom&&count.bottom>icon.top);
    return [a.id,{overlap,bar:bar.clientWidth,head:a.querySelector('.head').clientWidth,gap:Math.round(a.getBoundingClientRect().bottom-like.top-like.height/2),x:like.x,
      totals:bar.querySelectorAll('[data-xfc-views]').length,follow:!!follow?.width,
      upper:v?.bottom<=like.top&&(a.id==='legacy'||(icon?.bottom<=like.top&&v?.top<=icon.bottom&&v?.bottom>=icon.top)),
      dismiss:!!a.querySelector('[data-xfc-not-interested]')?.getClientRects().length}];
  })));
  const baseline={};
  const sizes=[900,565,564,544,528,518,508,480,465,464,448,400,360,359,344,312];
  for(const width of sizes){
    await page.setViewportSize({width,height:900});await settle();
    baseline[width]=await measure();
  }
  await page.evaluate(()=>fetch('/i/api/graphql/test/Bars').then(r=>r.json()));
  await page.waitForFunction(()=>document.querySelectorAll('[data-xfc-velocity]').length===4);
  for(const width of sizes){
    await page.setViewportSize({width,height:900});await settle();
    const rows=await measure();
    samples.push({width:rows.normal.bar,webTwoRows:rows.normal.upper,legacyTwoRows:rows.legacy.upper,
      overlap:rows.normal.overlap,emptyCountFollow:rows.fresh.follow});
    for(const key of ['normal','zero','native','legacy','fresh']){
      const row=rows[key],before=baseline[width][key];
      const noViewsLine = key==='native'||key==='fresh';
      if(row.gap!==before.gap||row.totals!==(noViewsLine?0:1))issues.push({width,key,row,before});
      if (noViewsLine) {
        if (row.follow!==(width>=512) || (width<512 && row.x!==before.x)) issues.push({width,key,placement:row});
      } else {
        const twoLines=row.bar<=(key==='legacy'?400:500);
        if (row.upper!==twoLines || (twoLines && key!=='legacy' && row.x!==before.x))
          issues.push({width,key,placement:row});
        if (key==='normal' && row.bar>=401&&row.bar<=500&&row.overlap) issues.push({width,key,overlap:true});
      }
      if (key!=='legacy' && row.dismiss!==(row.head>=280)) issues.push({width,key,dismiss:row.dismiss});
      if(key==='legacy'&&!row.dismiss)issues.push({width,reason:'legacy dismissal hidden'});
      if(key==='zero'&&!row.follow)issues.push({width,reason:'follow outside action bar'});
    }
  }
  await page.bringToFront();
  await page.locator('#zero [data-engagement-action="share"]').click();
  await settle();
  const item=page.locator('[data-xfc-copy-markdown]');
  if(await item.count()){
    await item.click();
    await page.waitForFunction(()=>document.querySelector('[data-xfc-copy-toast]'));
    assert.match(await page.evaluate(()=>navigator.clipboard.readText()),/Fixture 302[\s\S]*writer\/status\/302/);
  }else issues.push('missing Markdown on zero interactions');
  await page.evaluate(()=>{document.querySelector('#zero .actions').role='group';document.querySelector('#zero .like').textContent='1'});
  await settle();
  assert.equal((await measure()).zero.totals,1);
  await page.close();
  assert.deepEqual(issues,[]);
  check('web-action-bars',{samples, zeroInteractionMarkdown:true, lateGroupRole:true});
}
