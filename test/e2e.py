import sys, json, time
from playwright.sync_api import sync_playwright
url=sys.argv[1]; out=sys.argv[2]
with sync_playwright() as p:
    b=p.chromium.launch(args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'])
    errs=[]
    def page(vp,**kw):
        pg=b.new_page(viewport=vp,**kw)
        pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.on('console',lambda m:m.type=='error' and errs.append(m.text))
        return pg
    def settle(pg):
        pg.wait_for_timeout(1500)
        pg.wait_for_function('()=>zx.world() && !zx.world().busy',timeout=90000); pg.wait_for_timeout(2500)
    d=page({'width':1280,'height':800}); d.goto(url); settle(d); d.screenshot(path=out+'/3d.png')
    for m in ['2d','iso']:
        d.click(f'[data-mode="{m}"]'); d.wait_for_timeout(4000); settle(d); d.screenshot(path=out+f'/{m}.png')
    mem=[]
    for i in range(3):
        for dim in ['nether','end','overworld']:
            d.select_option('#dim',dim); settle(d)
            if i==0: d.screenshot(path=out+f'/{dim}.png')
        mem.append(d.evaluate('()=>({...zx.renderer.info.memory,tiles:zx.world().loaded})'))
    print('memory after each cycle',mem)
    ph=page({'width':390,'height':844},has_touch=True,is_mobile=True,device_scale_factor=2)
    ph.goto(url); settle(ph); ph.screenshot(path=out+'/phone.png')
    before=ph.evaluate('()=>({...zx.goal})')
    cdp=ph.context.new_cdp_session(ph)
    T=lambda t,pts: cdp.send('Input.dispatchTouchEvent',{'type':t,'touchPoints':[{'x':x,'y':y,'id':i} for i,(x,y) in enumerate(pts)]})
    T('touchStart',[(200,400)])
    for i in range(1,8): T('touchMove',[(200+i*12,400)])
    T('touchEnd',[])
    mid=ph.evaluate('()=>({...zx.goal})')
    T('touchStart',[(150,420),(240,420)])
    for i in range(1,8): T('touchMove',[(150-i*8,420),(240+i*8,420)])
    T('touchEnd',[])
    after=ph.evaluate('()=>({...zx.goal})')
    print('touch pan dx',round(mid['x']-before['x']),'dz',round(mid['z']-before['z']),'pinch span',round(mid['span']),'->',round(after['span']))
    ph.click('#menuBtn'); ph.wait_for_timeout(400); ph.screenshot(path=out+'/phone-menu.png')
    # in-browser import of the demo ZIP
    d.click('#menuBtn'); d.set_input_files('#menu input[type=file] >> nth=0','demo.zip'); d.click('#menu .primary')
    d.wait_for_selector('#menu a.primary',timeout=120000); settle(d); d.screenshot(path=out+'/import.png')
    print('browser import ok')
    print('errors',errs[:8])
    b.close()
