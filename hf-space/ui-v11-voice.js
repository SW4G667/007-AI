/* Octopus Voice: Web Speech API opcional, sem credenciais e com degradação elegante. */
(function(){
  if(window.__octopusVoiceLoaded)return;window.__octopusVoiceLoaded=true;
  const synth=window.speechSynthesis;
  const Recognition=window.SpeechRecognition||window.webkitSpeechRecognition;
  function button(label,id,title){const b=document.createElement('button');b.type='button';b.className='voiceBtn';b.id=id;b.textContent=label;b.title=title;b.setAttribute('aria-label',title);return b}
  function install(){const foot=document.querySelector('.composerFoot');if(!foot||foot.dataset.voiceReady)return;foot.dataset.voiceReady='1';const controls=foot.firstElementChild||foot;const listen=button('◉','voiceListen','Ditar por voz');const speak=button('◖','voiceSpeak','Ouvir a última resposta');controls.append(listen,speak);
    if(!Recognition){listen.disabled=true;listen.title='Ditado não suportado neste navegador'}else{let rec=null;listen.onclick=()=>{if(rec){rec.stop();return}rec=new Recognition();rec.lang='pt-BR';rec.interimResults=true;rec.continuous=false;listen.classList.add('is-listening');rec.onresult=e=>{const text=Array.from(e.results).map(r=>r[0]?.transcript||'').join('');const input=document.querySelector('#chatInput');if(input)input.value=text};rec.onerror=()=>{rec=null;listen.classList.remove('is-listening')};rec.onend=()=>{rec=null;listen.classList.remove('is-listening')};rec.start()}}
    speak.onclick=()=>{if(!synth)return; if(synth.speaking){synth.cancel();speak.classList.remove('is-listening');return}const rows=[...document.querySelectorAll('#chatMessages .v9Message:not(.user) .msgBody')];const text=rows.at(-1)?.innerText?.trim();if(!text)return;const u=new SpeechSynthesisUtterance(text);u.lang='pt-BR';u.rate=.98;u.onend=()=>speak.classList.remove('is-listening');speak.classList.add('is-listening');synth.speak(u)};
  }
  const boot=()=>{install();new MutationObserver(install).observe(document.body,{childList:true,subtree:true})};if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
