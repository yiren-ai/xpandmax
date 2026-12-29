import assert from 'node:assert/strict';

// Synthetic labels and accounts. No live site interactions.
export async function checkLocalized(context, check) {
  const failures = [];
  for (const [locale, profile, more, forYou] of [
    ['en','Profile','More','For You'], ['zh-tw','個人資料','更多','為你推薦'], ['ja','プロフィール','もっと見る','おすすめ']
  ]) {
    const page = await context.newPage();
    const native = '<button aria-label="'+more+'" data-slot="xds-menu-trigger" aria-haspopup="menu">…</button>';
    const nav = '<nav><a href="/home">Home</a><a href="/notifications"></a><a href="/i/chat"></a>'+
      '<a href="/viewer" aria-label="'+profile+'">Me</a></nav><footer><nav><a href="/decoy">Other</a></nav></footer>';
    const actions = '<div role="group"><div data-engagement-action="like"><button>Like</button></div>'+native+'</div>';
    const header = '<div id="r-author"><a href="/demo">Demo</a></div><a id="r-time" href="/demo/status/301">1h</a>';
    const detail = '<div data-anchor-to-hovered-child><a href="/demo">Demo</a></div>';
    const article = (focal=false) => '<article><div class="@container/post"><div class="author">'+
      (focal?detail:header)+native+'</div>'+actions+(focal?'<a href="/demo/status/301" data-base-ui-tooltip-trigger>1h</a>'+native:'')+'</div></article>';
    const profileHead = '<section><div style="display:flex;align-items:center">'+native+
      '<button id="bell" style="height:36px">Bell</button></div><div><h1>Demo</h1><span dir="ltr">@demo</span>'+
      '<div><a href="/demo/followers">List</a></div></div><div role="tablist">'+native+'</div></section>';
    const tablist = '<div role="tablist"><button role="tab" aria-selected="true">'+forYou+'</button><button role="tab">Other</button></div>';
    const cell = '<div><div><span><a href="/demo"><div dir="auto">Demo</div></a></span>'+
      '<span><a href="/demo" tabindex="-1"><span dir="ltr">@demo</span></a></span></div>'+
      '<span><button data-slot="xds-button" aria-label="@demo '+more+'">…</button></span></div>';
    let following = false;
    await page.route('https://x.com/i/api/graphql/test/People',r=>r.fulfill({json:{data:{user:{
      core:{screen_name:'demo'},relationship_counts:{followers:375},relationship_perspectives:{following}
    }}}}));
    const inspect = () => page.evaluate(()=>{
      const n=s=>document.querySelectorAll(s).length;
      const star=document.querySelector('[data-xfc-context="profile"]');
      return {star:n('article [data-xfc-special-follow]'),follow:n('[data-xfc-follow]'),block:n('[data-xfc-block]'),
        dismiss:n('[data-xfc-not-interested]'),profile:!!star,margin:star&&getComputedStyle(star).marginBottom,
        account:!!document.querySelector('main a[tabindex="-1"] + [data-xfc-badge][data-xfc-state="ready"]')};
    });
    const settle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())))));
    for (const [path,body,expected] of [
      ['/home',tablist+article(),{star:1,follow:1,dismiss:1}],
      ['/demo/status/301',article(true),{star:1,follow:1,dismiss:0}],
      ['/demo',profileHead+article(),{profile:true,margin:'0px',block:1,star:1,follow:1}],
      ['/viewer/following',cell,{account:true}]
    ]) {
      const url='https://x.com'+path;
      following=path==='/demo';
      await page.route(url,r=>r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8">'+nav+'<main>'+body+'</main>'}));
      await page.goto(url);
      await page.evaluate(()=>fetch('/i/api/graphql/test/People').then(r=>r.json()));
      await settle();
      const compare=async (key,values)=>{
        const observed=await inspect();
        for(const [k,v] of Object.entries(values))if(observed[k]!==v) failures.push([locale,path,key,k,v,observed[k]]);
      };
      await compare('initial',expected);
      if (path==='/demo'){
        await page.evaluate(()=>{const row=document.querySelector('section > div');row.append(row.querySelector('button[data-slot]').cloneNode(true))});
        await settle();await compare('ambiguous profile',{profile:false});
      }
      if(path==='/home'){
        await page.evaluate(()=>{const menu=document.querySelector('.author button[data-slot]');menu.after(menu.cloneNode(true))});
        await settle();await compare('ambiguous post',{star:0,follow:0,dismiss:0});
        if(locale!=='en'){
          await page.evaluate(()=>{
            document.querySelector('.author button[data-slot]').remove();
            document.querySelector('nav').insertAdjacentHTML('beforeend','<a href="/second">Another</a>');
          });
          await settle();await compare('ambiguous viewer',{star:0,follow:0,dismiss:0});
        }
      }
    }
    await page.close();
    if(!failures.some(f=>f[0]===locale))check('localized-'+locale,'Home, detail, profile, account list and duplicate native menu guards');
  }
  assert.deepEqual(failures,[]);
}
