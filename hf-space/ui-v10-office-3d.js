/* 007 Office 3D. Geometry and animation are rendered in WebGL; agent identities,
   jobs and run states always come from the existing workspace runtime. */
(function(){
  if(window.__office3dLoaded)return;
  window.__office3dLoaded=true;
  const ACTIVE=new Set(['queued','planning','executing','responding','verifying','waiting_user','paused','recovered']);
  const PLACES=[
    {x:-3.7,z:.2},{x:.1,z:-2.2},{x:3.6,z:.5},{x:-.4,z:3.4},
    {x:-6.6,z:3.5},{x:6.5,z:3.4},{x:-6,z:-2.8},{x:2.5,z:-4.8}
  ];
  const CAFE_SEATS=[{x:4.45,z:-3.65,heading:-Math.PI/2},{x:6.7,z:-3.65,heading:Math.PI/2},{x:5.6,z:-2.42,heading:0}];
  const $=s=>document.querySelector(s), arr=v=>Array.isArray(v)?v:[];
  const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
  const color=h=>{const n=parseInt(String(h).replace('#',''),16);return Number.isFinite(n)?[(n>>16&255)/255,(n>>8&255)/255,(n&255)/255]:[.7,.7,.7]};
  const vec=(x,y,z)=>[x,y,z];
  const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const norm=a=>{const n=Math.hypot(...a)||1;return a.map(v=>v/n)};
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  function multiply(a,b){const o=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)o[c*4+r]+=a[k*4+r]*b[c*4+k];return o}
  function view(eye,center){const z=norm(sub(eye,center)),x=norm(cross([0,1,0],z)),y=cross(z,x);return new Float32Array([x[0],y[0],z[0],0,x[1],y[1],z[1],0,x[2],y[2],z[2],0,-dot(x,eye),-dot(y,eye),-dot(z,eye),1])}
  function ortho(w,h){return new Float32Array([2/w,0,0,0,0,2/h,0,0,0,0,-1/70,0,0,0,0,1])}
  function model(x,y,z,w,h,d,r=0){const c=Math.cos(r),s=Math.sin(r);return new Float32Array([w*c,0,-w*s,0,0,h,0,0,d*s,0,d*c,0,x,y,z,1])}
  function cube(){const a=[],faces=[
    [[0,0,1],[-.5,-.5,.5],[.5,-.5,.5],[.5,.5,.5],[-.5,.5,.5]],
    [[0,0,-1],[.5,-.5,-.5],[-.5,-.5,-.5],[-.5,.5,-.5],[.5,.5,-.5]],
    [[1,0,0],[.5,-.5,.5],[.5,-.5,-.5],[.5,.5,-.5],[.5,.5,.5]],
    [[-1,0,0],[-.5,-.5,-.5],[-.5,-.5,.5],[-.5,.5,.5],[-.5,.5,-.5]],
    [[0,1,0],[-.5,.5,.5],[.5,.5,.5],[.5,.5,-.5],[-.5,.5,-.5]],
    [[0,-1,0],[-.5,-.5,-.5],[.5,-.5,-.5],[.5,-.5,.5],[-.5,-.5,.5]]
  ];for(const [n,p,q,r,s] of faces)for(const v of [p,q,r,p,r,s])a.push(...v,...n);return new Float32Array(a)}
  function round(lat=8,lon=12){const a=[];for(let i=0;i<lat;i++){const t0=Math.PI*i/lat,t1=Math.PI*(i+1)/lat;for(let j=0;j<lon;j++){const f0=2*Math.PI*j/lon,f1=2*Math.PI*(j+1)/lon;const p=(t,f)=>[.5*Math.sin(t)*Math.cos(f),.5*Math.cos(t),.5*Math.sin(t)*Math.sin(f)];for(const v of [p(t0,f0),p(t1,f0),p(t1,f1),p(t0,f0),p(t1,f1),p(t0,f1)])a.push(...v,...norm(v))}}return new Float32Array(a)}
  function cylinder(sides=16){const a=[];for(let j=0;j<sides;j++){const f=2*Math.PI*j/sides,g=2*Math.PI*(j+1)/sides,p=[.5*Math.cos(f),.5*Math.sin(f)],q=[.5*Math.cos(g),.5*Math.sin(g)];for(const v of [[p[0],-.5,p[1]],[q[0],-.5,q[1]],[q[0],.5,q[1]],[p[0],-.5,p[1]],[q[0],.5,q[1]],[p[0],.5,p[1]]])a.push(...v,...norm([v[0],0,v[2]]));for(const [y,n] of [[.5,[0,1,0]],[-.5,[0,-1,0]]])for(const v of [[0,y,0],[p[0],y,p[1]],[q[0],y,q[1]]])a.push(...v,...n)}return new Float32Array(a)}
  function shader(gl,type,source){const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s));return s}
  function graphics(canvas){
    const gl=canvas.getContext('webgl',{antialias:true,alpha:false,powerPreference:'low-power'});
    if(!gl)throw Error('WebGL indisponível neste aparelho');
    const program=gl.createProgram();
    gl.attachShader(program,shader(gl,gl.VERTEX_SHADER,'attribute vec3 aPos;attribute vec3 aNormal;uniform mat4 uVP;uniform mat4 uModel;varying float vLight;void main(){vec3 n=normalize(mat3(uModel)*aNormal);vLight=.64+.36*max(dot(n,normalize(vec3(-.45,.9,.6))),0.);gl_Position=uVP*uModel*vec4(aPos,1.);}'));
    gl.attachShader(program,shader(gl,gl.FRAGMENT_SHADER,'precision mediump float;uniform vec3 uColor;varying float vLight;void main(){gl_FragColor=vec4(uColor*vLight,1.);}'));
    gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);gl.enable(gl.DEPTH_TEST);gl.depthFunc(gl.LEQUAL);
    const attrs=[gl.getAttribLocation(program,'aPos'),gl.getAttribLocation(program,'aNormal')],u={vp:gl.getUniformLocation(program,'uVP'),model:gl.getUniformLocation(program,'uModel'),color:gl.getUniformLocation(program,'uColor')};
    const meshes={};for(const [name,data] of Object.entries({box:cube(),ball:round(),cyl:cylinder()})){const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);meshes[name]={buffer,count:data.length/6}}
    function draw(name,x,y,z,w,h,d,tint,r=0){const mesh=meshes[name];gl.bindBuffer(gl.ARRAY_BUFFER,mesh.buffer);for(let i=0;i<2;i++){gl.enableVertexAttribArray(attrs[i]);gl.vertexAttribPointer(attrs[i],3,gl.FLOAT,false,24,i*12)}gl.uniformMatrix4fv(u.model,false,model(x,y,z,w,h,d,r));gl.uniform3fv(u.color,color(tint));gl.drawArrays(gl.TRIANGLES,0,mesh.count)}
    return{gl,u,draw};
  }
  // Keep the same room and live agents usable when the device has no WebGL.
  function softwareGraphics(canvas){
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx)throw Error('Não foi possível iniciar o escritório neste navegador');
    let vp,w,h,faces=[];
    const point=(m,p)=>[m[0]*p[0]+m[4]*p[1]+m[8]*p[2]+m[12],m[1]*p[0]+m[5]*p[1]+m[9]*p[2]+m[13],m[2]*p[0]+m[6]*p[1]+m[10]*p[2]+m[14]];
    const depth=p=>vp[2]*p[0]+vp[6]*p[1]+vp[10]*p[2]+vp[14];
    const shade=(t,l)=>'rgb('+color(t).map(v=>Math.round(v*255*l)).join(',')+')';
    const box=cube();
    return{software:true,begin(matrix,width,height){vp=matrix;w=width;h=height;faces=[];ctx.fillStyle='#141d1b';ctx.fillRect(0,0,w,h)},
      draw(name,x,y,z,sx,sy,sz,tint,r=0){
        const m=model(x,y,z,sx,sy,sz,r);
        if(name==='ball'){
          const p=project(vp,[x,y,z],w,h),rx=Math.max(1,Math.hypot(vp[0]*sx,vp[8]*sz)*w/4),ry=Math.max(1,Math.hypot(vp[1]*sx,vp[5]*sy,vp[9]*sz)*h/4);
          faces.push({layer:2,depth:depth([x,y,z]),ellipse:[...p,rx,ry],fill:shade(tint,.94)});return;
        }
        if(name==='cyl'){
          const center=project(vp,[x,y+sy/2,z],w,h),a=project(vp,[x+sx/2,y+sy/2,z],w,h),b=project(vp,[x,y+sy/2,z+sz/2],w,h);
          const rx=Math.max(1,Math.hypot(a[0]-center[0],b[0]-center[0])),ry=Math.max(1,Math.hypot(a[1]-center[1],b[1]-center[1]));
          const bottom=project(vp,[x,y-sy/2,z],w,h);
          faces.push({layer:2,depth:depth([x,y,z]),points:[[center[0]-rx,center[1]],[center[0]+rx,center[1]],[bottom[0]+rx,bottom[1]],[bottom[0]-rx,bottom[1]]],fill:shade(tint,.73)});
          faces.push({layer:2,depth:depth([x,y,z])-.01,ellipse:[...center,rx,ry],fill:shade(tint,.98)});return;
        }
        // Boxes also provide a lightweight faceted approximation for cylinders.
        for(let i=0;i<box.length;i+=36){
          const vertices=[0,6,12,30].map(k=>point(m,[box[i+k],box[i+k+1],box[i+k+2]]));
          const points=vertices.map(p=>project(vp,p,w,h));
          const winding=(points[1][0]-points[0][0])*(points[2][1]-points[0][1])-(points[1][1]-points[0][1])*(points[2][0]-points[0][0]);
          if(winding>=0)continue;
          const n=norm([m[0]*box[i+3]+m[8]*box[i+5],m[5]*box[i+4],m[2]*box[i+3]+m[10]*box[i+5]]);
          faces.push({layer:y<.05&&sx>15?0:(sx>15||sz>10)?1:2,depth:vertices.reduce((s,p)=>s+depth(p),0)/4,points,fill:shade(tint,.64+.36*Math.max(0,dot(n,norm([-.45,.9,.6]))))});
        }
      },
      end(){faces.sort((a,b)=>a.layer-b.layer||b.depth-a.depth);for(const f of faces){ctx.fillStyle=f.fill;ctx.beginPath();if(f.ellipse)ctx.ellipse(...f.ellipse,0,0,Math.PI*2);else{f.points.forEach((p,i)=>i?ctx.lineTo(...p):ctx.moveTo(...p));ctx.closePath()}ctx.fill()}}
    };
  }
  function status(agent){
    const s=window.S||{},jobs=arr(s.jobs),runs=arr(s.agentRuns);
    const belongs=j=>j.agent_id===agent.id||j.role_key===agent.role_key||arr(j.agent_runs).some(r=>r.agent_id===agent.id&&r.status==='running');
    const job=jobs.filter(j=>belongs(j)&&ACTIVE.has(j.status)).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0];
    const run=runs.filter(r=>r.agent_id===agent.id&&r.status==='running'&&(!job||!r.job_id||r.job_id===job.id)).sort((a,b)=>Number(b.updated_at||0)-Number(a.updated_at||0))[0];
    let label='Disponível',mode='idle';
    if(job){const t=String(run?.tool||'').toLowerCase(),p=String(job.phase||job.status||'');
      if(job.status==='waiting_user'||job.status==='paused'){label='Aguardando';mode='waiting'}
      else if(/browser|search|naveg/.test(t)){label='Navegando';mode='browsing'}
      else if(/code|file|git|project|build/.test(t)){label='Programando';mode='coding'}
      else if(/test|review|verify/.test(t)||p==='verifying'){label='Revisando';mode='reviewing'}
      else if(p==='planning'||job.status==='planning'){label='Planejando';mode='planning'}
      else{label=job.status==='queued'?'Na fila':'Trabalhando';mode=job.status==='queued'?'queued':'working'}
    }
    return{job,run,label,mode};
  }
  function sceneRoom(draw){
    const b=(...args)=>draw('box',...args),c=(...args)=>draw('cyl',...args),o=(...args)=>draw('ball',...args);
    b(0,-.16,0,20,.32,15,'#8a9f82');
    b(0,-.005,0,19.8,.03,14.8,'#a4b796');
    b(0,2.2,-7.5,20,4.4,.2,'#c5d0bf');
    b(-10,2.2,0,.2,4.4,15,'#d2daca');
    b(0,.14,-7.36,20,.22,.2,'#34443e');
    b(-9.85,.14,0,.2,.22,15,'#34443e');
    b(0,4.35,-7.4,20,.12,.3,'#303e3b');
    b(-9.85,4.35,0,.3,.12,15,'#303e3b');
    for(let x=-9;x<=9;x+=2.25)b(x,2.3,-7.36,.025,4.1,.025,'#abb7aa');
    for(let z=-6.6;z<7;z+=2.2)b(-9.72,2.3,z,.025,4.1,.025,'#b3c0b1');
    // Old fashioned filing cabinets and a clock keep the room readable at a glance.
    for(let i=0;i<2;i++){b(-7.7+i*.8,1.04,-6.65,.72,2.05,.65,'#bec8b5');for(let j=0;j<4;j++)b(-7.7+i*.8,.35+j*.43,-6.26,.56,.025,.025,'#849b89')}
    c(5.5,3.1,-7.18,.62,.1,.62,'#273530');c(5.5,3.1,-7.11,.43,.055,.43,'#eee9d8');
    b(5.51,3.24,-7.06,.018,.23,.02,'#273530');
    // Café counter: beans, control panel, portafilter, drip tray and waiting cups.
    b(8.5,.63,-6.35,2,1.26,.95,'#34493d');
    b(8.5,1.31,-6.35,2.1,.12,1.05,'#d4cbb1');
    b(8.4,1.78,-6.35,.9,.86,.68,'#d5d7c9');
    b(8.4,1.76,-5.99,.61,.44,.06,'#283b32');
    b(8.4,1.87,-5.86,.12,.1,.27,'#a0a59a');
    c(8.4,1.52,-5.91,.19,.22,.19,'#eee8ce');
    b(8.76,1.98,-5.98,.07,.07,.06,'#dcb471');
    b(8.4,1.38,-5.95,.7,.055,.38,'#25352c');
    b(8.18,1.92,-5.94,.1,.11,.05,'#d9b671');
    b(8.58,1.92,-5.94,.1,.11,.05,'#6ba389');
    c(9.13,1.55,-6.35,.26,.64,.26,'#483b31');c(9.13,1.92,-6.35,.29,.12,.29,'#d7c4a0');
    for(let i=0;i<3;i++)c(7.7+i*.32,1.44,-6.3,.18,.17,.18,'#f5edda');
    b(6.55,1.32,-6.45,1.15,2.64,.85,'#253a32');
    b(6.45,1.65,-5.99,.74,1.5,.04,'#102b28');
    for(let row=0;row<4;row++)for(let col=0;col<3;col++)b(6.2+col*.24,2.16-row*.32,-5.94,.16,.19,.09,['#cf985a','#d4b96d','#9da67c'][col]);
    b(6.98,1.85,-5.98,.12,.3,.05,'#a4cdb0');
    b(6.5,.43,-5.96,.66,.22,.08,'#13231e');
    b(6.55,2.72,-6.43,1.22,.09,.94,'#182b26');
    b(6.5,.72,-5.92,.78,.05,.18,'#d1c2a1');
    for(let row=0;row<4;row++)for(let col=0;col<3;col++)b(6.18+col*.24,2.16-row*.32,-5.885,.11,.045,.02,'#504435');
    // Plants: solid pots and low poly leaves.
    for(const [x,z] of [[-8.8,-6.6],[8.9,6.4]]){c(x,.29,z,.52,.48,.52,'#9a6f55');b(x,.65,z,.07,.52,.07,'#425d43');for(let i=0;i<6;i++){const a=i*Math.PI/3;o(x+Math.cos(a)*.27,.9+Math.sin(i*3)*.08,z+Math.sin(a)*.27,.18,.53,.3,'#587e54')}}
    // Round meeting / coffee table and three chairs.
    c(5.6,.68,-3.65,1.75,.14,1.75,'#ebe9d8');c(5.6,.35,-3.65,.22,.65,.22,'#283d33');
    for(const {x,z,heading} of CAFE_SEATS)chair(draw,x,z,heading);
    b(5.6,.78,-3.65,.32,.025,.23,'#c8b486');
    for(const [x,z] of [[5.15,-3.65],[5.98,-3.7]]){c(x,.87,z,.17,.19,.17,'#f4ead3');c(x,.91,z,.13,.025,.13,'#6e4930')}
    if([...people.values()].some(p=>p.stage==='brewing')){c(8.4,1.69,-5.85,.025,.24,.025,'#a96c3d');b(8.08,1.9,-5.9,.09,.06,.04,'#86e0a6')}
    // One warm hanging lamp over the rear station.
    b(.1,3.45,-2.2,.035,1.8,.035,'#24342c');c(.1,2.52,-2.2,.74,.35,.74,'#26372f');
    for(const p of PLACES.slice(0,Math.max(3,Math.min(PLACES.length,people.size))))desk(draw,p.x,p.z);
  }
  function chair(draw,x,z,heading=0){
    const ca=Math.cos(heading),sa=Math.sin(heading);
    const b=(dx,y,dz,w,h,d,tint)=>draw('box',x+dx*ca+dz*sa,y,z-dx*sa+dz*ca,w,h,d,tint,heading);
    // One anchored, oriented chair per seat: feet contact the floor, back sits
    // behind the character and the arms do not pass through the tabletop.
    b(0,.46,0,.67,.14,.65,'#3e594b');b(0,.49,-.10,.54,.07,.38,'#77937b');
    b(0,.89,.32,.67,.72,.12,'#314c40');b(0,.95,.24,.53,.41,.07,'#66816b');
    for(const dx of [-.26,.26])for(const dz of [-.22,.24])b(dx,.22,dz,.07,.44,.07,'#2b4037');
    for(const dx of [-.34,.34]){b(dx,.65,.02,.06,.27,.06,'#30483c');b(dx,.78,.02,.10,.05,.44,'#496453')}
  }
  function desk(draw,x,z){
    const b=(...a)=>draw('box',...a),c=(...a)=>draw('cyl',...a);
    c(x,.012,z,.0+2.35,.015,1.8,'#8eaa8b');
    // Three substantial cubicle walls frame each station like the reference room.
    b(x, .78,z-.77,2.1,1.56,.12,'#2d4438');
    b(x-1.02,.78,z-.08,.12,1.56,1.5,'#30483c');
    b(x+1.02,.78,z-.08,.12,1.56,1.5,'#30483c');
    b(x,.30,z+.24,1.72,.6,.12,'#293c33');
    b(x,.77,z,1.68,.09,1.05,'#ece5cb');
    b(x,.92,z-.28,.5,.42,.4,'#e5dcc5');
    b(x,1.01,z-.045,.41,.28,.025,'#8bc5ac');
    b(x,.84,z+.19,.6,.035,.22,'#d7cfb9');
    b(x+.57,.83,z+.25,.12,.055,.12,'#c9c4ab');
    b(x-.68,.8,z-.3,.14,.2,.18,'#d1b184');
    // Chair stays in scene even when the worker stands.
    chair(draw,x,z+.95,0);
  }
  function worker(draw,x,z,pose,gait,activity,accent,heading,coffee=false,variant=0,walkAmount=0){
    const sit=clamp(pose,0,1),walking=walkAmount>.05,cycle=Math.sin(gait),bob=walking?Math.abs(cycle)*.052*walkAmount:Math.sin(gait*.35)*.008;
    const ca=Math.cos(heading),sa=Math.sin(heading);
    const at=(dx,dz)=>[x+dx*ca+dz*sa,z-dx*sa+dz*ca];
    const b=(dx,y,dz,w,h,d,tint)=>{const p=at(dx,dz);draw('box',p[0],y,p[1],w,h,d,tint,heading)};
    const o=(dx,y,dz,w,h,d,tint)=>{const p=at(dx,dz);draw('ball',p[0],y,p[1],w,h,d,tint)};
    const p=at(0,0);draw('cyl',p[0],.012,p[1],.64,.012,.38,'#839d83');
    for(const sign of [-1,1]){
      const stride=walking?cycle*sign*.16*walkAmount:0,footLift=walking?Math.max(0,cycle*sign)*.12*walkAmount:0;
      // A seated character has horizontal thighs, bent knees and feet on the floor.
      b(sign*.13,.31+sit*.17,-.03-sit*.18+stride*.55,.16,.42-sit*.24,.19+sit*.30,'#343c3c');
      b(sign*.13,.26,-.04-sit*.42+stride,.15,.43,.16,'#343c3c');
      o(sign*.13,.07+footLift,-.14-sit*.43+stride,.22,.12,.30,'#252b2c');
    }
    b(0,.88+sit*.08+bob,0,.48,.58,.32,['#eee9db','#d9e5d9','#f0e4cf','#e5e5d9'][variant%4]);
    b(0,.85+sit*.08+bob,.17,.31,.22,.035,accent);
    b(0,1.12+sit*.08+bob,-.16,.29,.045,.025,'#fff5dc');
    for(const sign of [-1,1]){
      const swing=walking?cycle*sign*.12*walkAmount:coffee&&sign===1?.12:activity?Math.sin(gait*2+sign)*.035:0;
      b(sign*.30,.85+sit*.06+bob+swing,-.02-sit*.11,.16,.42,.18,'#eee9db');
      o(sign*.31,.61+sit*.06+bob+swing,-.03-sit*.22,.15,.15,.15,'#c69b7f');
    }
    // Larger head, layered hair and facial features read clearly at mobile scale.
    o(0,1.41+sit*.08+bob,0,.78,.72,.73,['#d4ac8e','#e2bc9b','#bb896f','#d6a789'][variant%4]);
    o(0,1.70+sit*.08+bob,.07,.82,.43,.77,['#242420','#463029','#32241e','#292a25'][variant%4]);
    for(const sign of [-1,1]){
      o(sign*.37,1.44+sit*.08+bob,.02,.13,.23,.15,'#c99e82');
      o(sign*.15,1.43+sit*.08+bob,-.354,.047,.055,.028,'#252423');
      o(sign*.14,1.45+sit*.08+bob,-.377,.016,.016,.014,'#f8f4e9');
    }
    b(0,1.25+sit*.08+bob,-.37,.12,.021,.013,'#8c5d53');
    b(0,1.70+sit*.08+bob,-.275,.68,.13,.14,['#242420','#463029','#32241e','#292a25'][variant%4]);
    if(coffee){const hand=at(.32,-.25);draw('cyl',hand[0],.79+sit*.06+bob,hand[1],.18,.21,.18,'#f1e7d0');draw('cyl',hand[0],.90+sit*.06+bob,hand[1],.13,.025,.13,'#6e482e')}
    if(activity&&sit>.9)o(.20,1.69+sit*.08+bob,-.09,.08,.08,.08,'#d6b771');
  }
  let canvas,renderer,overlay,labels,scene,raf,last=0,yaw=.71,pitch=.64,zoom=25,drag=null,panMode=false,focusX=0,focusZ=0;
  const people=new Map();
  function walkPath(from,to){
    const step=.43,minX=-9.3,minZ=-6.6,maxX=9.3,maxZ=6.7;
    const nx=Math.round((maxX-minX)/step),nz=Math.round((maxZ-minZ)/step);
    const cell=p=>({i:clamp(Math.round((p.x-minX)/step),0,nx),j:clamp(Math.round((p.z-minZ)/step),0,nz)});
    const point=(i,j)=>({x:minX+i*step,z:minZ+j*step});
    const start=cell(from),goal=cell(to),key=(i,j)=>i+','+j;
    const blocked=(i,j)=>{const p=point(i,j);return PLACES.slice(0,4).some(d=>Math.abs(p.x-d.x)<1.27&&p.z>d.z-1.06&&p.z<d.z+1.13)||Math.hypot(p.x-5.6,p.z+3.65)<.97||p.x>6.0&&p.x<7.2&&p.z< -5.55||p.x>7.25&&p.z< -5.7};
    const open=[{...start,f:0}],came=new Map(),cost=new Map([[key(start.i,start.j),0]]),closed=new Set();
    const dirs=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
    while(open.length){open.sort((a,b)=>a.f-b.f);const cur=open.shift(),ck=key(cur.i,cur.j);if(closed.has(ck))continue;closed.add(ck);
      if(cur.i===goal.i&&cur.j===goal.j){const route=[];let k=ck;while(k!==key(start.i,start.j)){const [i,j]=k.split(',').map(Number);route.unshift(point(i,j));k=came.get(k);if(!k)break}route.push(to);return route}
      for(const [di,dj] of dirs){const i=cur.i+di,j=cur.j+dj,nk=key(i,j);if(i<0||i>nx||j<0||j>nz||closed.has(nk))continue;
        if(blocked(i,j)&&nk!==key(goal.i,goal.j))continue;
        if(di&&dj&&(blocked(cur.i+di,cur.j)||blocked(cur.i,cur.j+dj)))continue;
        const next=(cost.get(ck)||0)+(di&&dj?1.414:1);if(next>=(cost.get(nk)??Infinity))continue;
        came.set(nk,ck);cost.set(nk,next);open.push({i,j,f:next+Math.hypot(goal.i-i,goal.j-j)})}
    }
    return [to];
  }
  function journey(p,stage){
    p.stage=stage;
    if(stage==='to_machine'){
      const exit={x:p.home.x,z:p.home.z+1.48},machine={x:8.35,z:-4.88};
      p.path=[exit,...walkPath(exit,machine)];
    }
    else if(stage==='to_table')p.path=walkPath(p,{x:CAFE_SEATS[p.seatIndex].x,z:CAFE_SEATS[p.seatIndex].z});
    else if(stage==='to_desk'){
      const entry={x:p.home.x,z:p.home.z+1.48};
      p.path=[...walkPath(p,entry),{x:p.home.x,z:p.home.z+.95}];
    }
    else p.path=[];
    p.target=p.path[0]||{x:p.x,z:p.z};
  }
  function project(vp,p,w,h){const x=p[0],y=p[1],z=p[2],q=[vp[0]*x+vp[4]*y+vp[8]*z+vp[12],vp[1]*x+vp[5]*y+vp[9]*z+vp[13],vp[3]*x+vp[7]*y+vp[11]*z+vp[15]];return[(q[0]/q[2]+1)*w/2,(1-q[1]/q[2])*h/2]}
  function sync(){
    const agents=arr(window.S?.agents).filter(a=>a.enabled!==false).slice(0,16);
    const keys=new Set(agents.map(a=>String(a.id)));
    for(const [id,p] of people)if(!keys.has(id)){p.button.remove();people.delete(id)}
    agents.forEach((agent,index)=>{
      const id=String(agent.id),existing=people.get(id),place=existing?.home||PLACES[index]||{x:-7+(index%4)*4.5,z:-3+Math.floor(index/4)*3.2};
      let p=existing;if(!p){const button=document.createElement('button');button.type='button';button.className='office3dAgent';button.innerHTML='<span class="office3dBubble" hidden></span><b></b><small></small>';button.addEventListener('click',()=>{if(window.S)window.S.selectedAgentId=id;const title=$('#workPanelTitle');if(title)title.textContent=people.get(id)?.agent.name||'Agente';openPanel('chat')});labels.appendChild(button);p={x:place.x,z:place.z+.95,button,gait:0,pose:1,heading:0,home:place,nextBreakAt:Date.now()+(index===agents.length-1?1400:47000+index*21000),stage:'desk',path:[],target:{x:place.x,z:place.z+.95},seatIndex:0,stageUntil:0,walkAmount:0};people.set(id,p)}
      p.agent=agent;p.home=place;p.state=status(agent);
      const now=Date.now();
      if(p.state.job){if(!['desk','to_desk'].includes(p.stage))journey(p,'to_desk');p.nextBreakAt=Math.max(p.nextBreakAt,now+45000)}
      else if(now>=p.nextBreakAt&&p.stage==='desk'){
        // The machine serves one character at a time; nearby agents can still meet at the table.
        const machineBusy=[...people.values()].some(other=>other!==p&&['to_machine','brewing'].includes(other.stage));
        const occupied=new Set([...people.values()].filter(other=>other!==p&&['to_table','table'].includes(other.stage)).map(other=>other.seatIndex));
        const open=[0,1,2].find(i=>!occupied.has(i));
        if(!machineBusy&&open!==undefined){p.seatIndex=open;journey(p,'to_machine');p.nextBreakAt=now+145000+index*13000}
      }
      const breakTime=!['desk','to_desk'].includes(p.stage);
      const latest=arr(window.S?.coordination).filter(c=>String(c.from_agent_id)===id&&now/1000-Number(c.created_at||0)<28).sort((a,b)=>Number(b.created_at)-Number(a.created_at))[0];
      const bubble=p.button.querySelector('.office3dBubble');
      const partner=arr(window.S?.agents).find(a=>String(a.id)===String(latest?.to_agent_id))?.name||'Equipe';
      // Coordination events prove the exchange; captions never expose raw model output.
      let speech=latest?String(latest.summary||'').replace(/<think>[\s\S]*?<\/think>/gi,'').trim().slice(0,120):'';
      // Only actual coordination events may become words above a character.
      p.talking=!!latest;
      bubble.hidden=!speech;if(speech&&bubble.textContent!==speech)bubble.textContent=speech;
      const name=agent.name||agent.role_label||'Agente';
      const label=breakTime?(p.stage==='brewing'?'Pegando café':p.stage==='table'?'No café':'Indo ao café'):p.state.label;
      if(p.button.querySelector('b').textContent!==name)p.button.querySelector('b').textContent=name;
      if(p.button.querySelector('small').textContent!==label)p.button.querySelector('small').textContent=label;
      p.button.title=name+' · '+p.state.label;
      p.button.setAttribute('aria-label','Conversar com '+name+'. '+label);
      p.button.dataset.mode=p.state.mode;
    });
    const summary=$('#office3dCount');if(summary)summary.textContent=agents.length?agents.length+' agentes · '+agents.filter(a=>status(a).job).length+' em tarefa':'Nenhum agente configurado';
  }
  function frame(t){
    raf=requestAnimationFrame(frame);
    if(!canvas?.isConnected||!document.body.classList.contains('officeImmersive'))return;
    if(t-last<(renderer.software?50:32))return;
    const dt=clamp((t-last)/1000,0,renderer.software?.16:.08);last=t;
    const rect=canvas.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    const pixelRatio=Math.min(devicePixelRatio||1,1.7),w=Math.min(1900,Math.round(rect.width*pixelRatio)),h=Math.min(1400,Math.round(rect.height*pixelRatio));
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h}
    const {gl,u,draw}=renderer;
    const aspect=rect.width/rect.height,eye=[focusX+Math.sin(yaw)*zoom*Math.cos(pitch),zoom*Math.sin(pitch),focusZ+Math.cos(yaw)*zoom*Math.cos(pitch)];
    const height=(aspect<.7?Math.max(42,22/aspect):Math.max(19,Math.min(34,22/aspect)))*zoom/25;
    const vp=multiply(ortho(height*aspect,height),view(eye,[focusX+(aspect<.7?1.4:0),.8,focusZ]));
    if(renderer.software)renderer.begin(vp,w,h);
    else{gl.viewport(0,0,w,h);gl.clearColor(.055,.075,.075,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.uniformMatrix4fv(u.vp,false,vp)}
    sceneRoom(draw);
    let n=0;
    for(const p of people.values()){
      const dx=p.target.x-p.x,dz=p.target.z-p.z,dist=Math.hypot(dx,dz);
      const walking=dist>.045;
      p.walkAmount+=((walking?1:0)-p.walkAmount)*Math.min(1,dt*8);
      if(walking){const move=Math.min(dist,dt*1.75);p.x+=dx/dist*move;p.z+=dz/dist*move;const heading=Math.atan2(-dx,-dz);p.heading+=Math.atan2(Math.sin(heading-p.heading),Math.cos(heading-p.heading))*Math.min(1,dt*6)}
      else if(p.path.length){p.path.shift();p.target=p.path[0]||{x:p.x,z:p.z}}
      else if(p.stage==='to_machine'){p.stage='brewing';p.stageUntil=Date.now()+3200;p.heading=0}
      else if(p.stage==='brewing'&&Date.now()>p.stageUntil)journey(p,'to_table');
      else if(p.stage==='to_table'){p.stage='table';p.stageUntil=Date.now()+26000;p.heading=CAFE_SEATS[p.seatIndex].heading}
      else if(p.stage==='table'&&Date.now()>p.stageUntil)journey(p,'to_desk');
      else if(p.stage==='to_desk'){p.stage='desk';p.heading=0}
      const seated=!walking&&!p.path.length&&['desk','table'].includes(p.stage);
      p.pose+=((seated?1:0)-p.pose)*Math.min(1,dt*6);
      if(seated){const facing=p.stage==='table'?CAFE_SEATS[p.seatIndex].heading:0;p.heading+=Math.atan2(Math.sin(facing-p.heading),Math.cos(facing-p.heading))*Math.min(1,dt*5)}
      p.gait+=dt*(walking?9:1.5);
      const variant=n++%4;
      worker(draw,p.x,p.z,p.pose,p.gait,!!p.state.job||p.talking,['#b8a071','#82ab8d','#b797a6','#c8a478'][variant],p.heading,['to_table','table'].includes(p.stage),variant,p.walkAmount);
      const [px,py]=project(vp,[p.x,1.9,p.z],rect.width,rect.height);
      p.button.style.transform='translate(-50%,-100%) translate('+px.toFixed(1)+'px,'+py.toFixed(1)+'px)';
    }
    renderer.end?.();
  }
  function openPanel(tab){document.body.dataset.officeTab=tab;window.openChat?.(true);window.setWorkTab?.(tab);if(tab==='chat')$('#chatInput')?.focus()}
  function controls(){
    scene=$('#officeCanvas');if(!scene||scene.querySelector('.office3dLayer'))return;
    scene.classList.add('office3dRoom');
    const layer=document.createElement('div');layer.className='office3dLayer';
    layer.innerHTML='<canvas id="office3dCanvas" aria-label="Escritório de agentes em 3D"></canvas><div class="office3dLabels"></div><nav class="office3dNav" aria-label="Controles do escritório"><button id="office3dMenu" aria-label="Abrir menu">☰</button><strong id="office3dTitle">AGENT OFFICE</strong><button id="office3dChat">CHAT DA EQUIPE</button><button id="office3dBrowser">BROWSER PREVIEW</button><button id="office3dTasks">TAREFAS</button><small id="office3dCount">Carregando agentes…</small></nav><div class="office3dZoom"><button id="office3dPan" aria-label="Mover câmera">Mover</button><button id="office3dCenter" aria-label="Centralizar câmera">⌖</button><button id="office3dIn" aria-label="Aproximar">+</button><button id="office3dOut" aria-label="Afastar">−</button></div><div class="office3dHint">Arraste para girar · toque em um agente para conversar</div><div class="office3dError" hidden></div>';
    scene.appendChild(layer);canvas=layer.querySelector('canvas');overlay=layer;labels=layer.querySelector('.office3dLabels');
    try{renderer=graphics(canvas)}catch(error){
      const replacement=canvas.cloneNode();canvas.replaceWith(replacement);canvas=replacement;
      try{renderer=softwareGraphics(canvas)}catch(fallbackError){layer.querySelector('.office3dError').hidden=false;layer.querySelector('.office3dError').textContent=fallbackError.message}
    }
    $('#office3dTitle').textContent=window.S?.workspace?.name||'AGENT OFFICE';
    $('#office3dMenu').onclick=()=>window.openSidebar?.();
    $('#office3dChat').onclick=()=>{if(window.S)window.S.selectedAgentId=null;openPanel('chat')};
    $('#office3dBrowser').onclick=()=>openPanel('browser');
    $('#office3dTasks').onclick=()=>openPanel('tasks');
    $('#office3dIn').onclick=()=>zoom=clamp(zoom-2,17,36);
    $('#office3dOut').onclick=()=>zoom=clamp(zoom+2,17,36);
    $('#office3dCenter').onclick=()=>{focusX=0;focusZ=0;yaw=.71;pitch=.64;zoom=25};
    $('#office3dPan').onclick=()=>{panMode=!panMode;$('#office3dPan').classList.toggle('active',panMode);$('#office3dPan').setAttribute('aria-pressed',String(panMode))};
    canvas.addEventListener('pointerdown',e=>{drag={x:e.clientX,y:e.clientY,yaw,pitch,focusX,focusZ,pan:panMode||e.shiftKey};canvas.setPointerCapture(e.pointerId)});
    canvas.addEventListener('pointermove',e=>{if(!drag)return;if(drag.pan){const scale=zoom/Math.max(360,canvas.clientWidth);focusX=clamp(drag.focusX-(e.clientX-drag.x)*scale,-7,7);focusZ=clamp(drag.focusZ+(e.clientY-drag.y)*scale,-5,5)}else{yaw=clamp(drag.yaw+(e.clientX-drag.x)*.004,-.1,1.55);pitch=clamp(drag.pitch+(e.clientY-drag.y)*.003,.38,1.1)}});
    canvas.addEventListener('pointerup',()=>drag=null);
    canvas.addEventListener('pointercancel',()=>drag=null);
    canvas.addEventListener('wheel',e=>{e.preventDefault();zoom=clamp(zoom+Math.sign(e.deltaY)*1.5,17,36)},{passive:false});
    sync();if(renderer)raf=requestAnimationFrame(frame);
  }
  function route(){
    const office=$('.page[data-page="office"]')?.classList.contains('active');
    const was=document.body.classList.contains('officeImmersive');
    document.body.classList.toggle('officeImmersive',!!office);
    if(office){controls();if(!was)window.openChat?.(false);const title=$('#office3dTitle');if(title)title.textContent=window.S?.workspace?.name||'AGENT OFFICE';sync()}
  }
  function boot(){
    controls();route();
    const page=$('.page[data-page="office"]');
    if(page)new MutationObserver(route).observe(page,{attributes:true,attributeFilter:['class']});
    const agents=$('#officeStations');
    if(agents)new MutationObserver(sync).observe(agents,{childList:true});
    document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(raf);raf=0}else if(!raf)raf=requestAnimationFrame(frame)});
    setInterval(()=>{if(document.body.classList.contains('officeImmersive'))sync()},1200);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();

