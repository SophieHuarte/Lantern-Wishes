const form = document.querySelector('#wish-form');
    const input = document.querySelector('#wish-input');
    const field = document.querySelector('.lantern-field');
    const sky = document.querySelector('.sky');
    const wishStatus = document.querySelector('#wish-status');
    const wishesApi = '/api/wishes';

    const updateLanternFieldSize = () => {
      sky.style.setProperty('--lantern-field-width', `${document.documentElement.clientWidth}px`);
      sky.style.setProperty('--lantern-field-height', `${document.documentElement.clientHeight}px`);
    };
    updateLanternFieldSize();
    window.addEventListener('resize', updateLanternFieldSize);

    const seenWishIds = new Set();
    let latestWishId = 0;

    function makeWishLantern(wishData, animate = false) {
      if (wishData.id != null) {
        const id = String(wishData.id);
        if (seenWishIds.has(id)) return;
        seenWishIds.add(id);
      }
      // Give the full saved collection a stable, even spread across the sky.
      // The low-discrepancy sequence keeps earlier wishes from staying bunched
      // on the right and gives every browser the same positions after reload.
      const wishId = Number(wishData.id);
      const spread = Number.isSafeInteger(wishId)
        ? ((wishId * 0.61803398875) % 1 + 1) % 1
        : null;
      const displayX = spread === null ? Number(wishData.x) : 8 + spread * 84;
      const lantern = document.createElement('button');
      lantern.type = 'button';
      lantern.className = `lantern ${animate ? 'new-lantern' : 'saved-lantern'}${displayX > 50 ? ' wish-left' : ''}`;
      const createdAt = new Date(wishData.created_at);
      const formattedDate = Number.isFinite(createdAt.getTime())
        ? new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(createdAt)
        : '';
      lantern.style.setProperty('--x', `${displayX.toFixed(2)}%`);
      lantern.style.setProperty('--rest', `${wishData.rest}%`);
      lantern.style.setProperty('--size', `${wishData.size}px`);
      lantern.style.setProperty('--sway', `${wishData.sway}s`);
      lantern.style.setProperty('--delay', `${wishData.delay || 0}s`);
      lantern.setAttribute('aria-label', `Floating lantern. Wish: ${wishData.text}${formattedDate ? `. Sent on ${formattedDate}` : ''}`);

      const shell = document.createElement('span');
      shell.className = 'shell';
      const flame = document.createElement('i');
      flame.className = 'flame';
      shell.append(flame);
      const rim = document.createElement('i');
      rim.className = 'rim';
      const wishText = document.createElement('span');
      wishText.className = 'wish';
      if (formattedDate) {
        const date = document.createElement('time');
        date.className = 'wish-date';
        date.dateTime = createdAt.toISOString();
        date.textContent = formattedDate;
        wishText.append(date);
      }
      const message = document.createElement('span');
      message.className = 'wish-message';
      message.textContent = wishData.text;
      wishText.append(message);
      lantern.append(shell, rim, wishText);
      field.append(lantern);

      if (animate) {
        lantern.addEventListener('animationend', (event) => {
          if (event.animationName !== 'lantern-launch') return;
          lantern.classList.remove('new-lantern');
          lantern.classList.add('saved-lantern');
          lantern.style.animation = '';
        }, { once: true });
      }
      return lantern;
    }

    async function getSharedWishes(after = 0) {
      const endpoint = after ? `${wishesApi}?after=${after}` : wishesApi;
      const response = await fetch(endpoint, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || `Could not load wishes (HTTP ${response.status}).`);
      }
      return response.json();
    }

    async function loadSharedWishes() {
      try {
        const wishes = await getSharedWishes();
        if (Array.isArray(wishes)) {
          wishes.forEach((wishData) => {
            makeWishLantern(wishData);
            const id = Number(wishData.id);
            if (Number.isSafeInteger(id)) latestWishId = Math.max(latestWishId, id);
          });
        }
        await connectToLiveWishes();
      } catch (error) {
        console.error(error);
        wishStatus.textContent = 'Saved wishes could not load. Check Supabase settings and redeploy.';
      }
    }

    async function catchUpMissedWishes() {
      const newWishes = await getSharedWishes(latestWishId);
      if (!Array.isArray(newWishes)) return;
      newWishes.forEach((wishData) => {
        makeWishLantern(wishData, true);
        const id = Number(wishData.id);
        if (Number.isSafeInteger(id)) latestWishId = Math.max(latestWishId, id);
      });
    }

    async function connectToLiveWishes() {
      let fallbackTimer;
      const startFallbackPolling = () => {
        if (fallbackTimer) return;
        fallbackTimer = window.setInterval(async () => {
          if (document.hidden) return;
          try {
            await catchUpMissedWishes();
          } catch (error) {
            console.error('Wish sync fallback failed:', error);
          }
        }, 3000);
      };

      try {
        const configResponse = await fetch('/api/realtime-config', { cache: 'no-store' });
        const config = await configResponse.json().catch(() => ({}));
        if (!configResponse.ok) throw new Error(config.error || 'Realtime configuration is missing.');

        if (config.localPreview) {
          wishStatus.textContent = 'Local preview: wishes are temporary and stored in memory.';
          startFallbackPolling();
          return;
        }

        const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
        const realtimeClient = createClient(config.url, config.publishableKey, {
          auth: { persistSession: false, autoRefreshToken: false }
        });
        const channel = realtimeClient
          .channel('lantern-wishes-live')
          .on('postgres_changes', {
            event: 'INSERT',
            schema: 'public',
            table: 'lantern_wishes'
          }, ({ new: row }) => {
            const wishData = { ...row, text: row.wish };
            makeWishLantern(wishData, true);
            const id = Number(wishData.id);
            if (Number.isSafeInteger(id)) latestWishId = Math.max(latestWishId, id);
          })
          .subscribe((status) => {
            if (status === 'SUBSCRIBED') {
              if (fallbackTimer) window.clearInterval(fallbackTimer);
              fallbackTimer = undefined;
              wishStatus.textContent = '';
              catchUpMissedWishes().catch((error) => console.error('Wish catch-up failed:', error));
            } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
              wishStatus.textContent = 'Live connection paused; reconnecting…';
              startFallbackPolling();
            }
          });

        window.addEventListener('beforeunload', () => {
          if (fallbackTimer) window.clearInterval(fallbackTimer);
          realtimeClient.removeChannel(channel);
        }, { once: true });
      } catch (error) {
        console.error('Realtime setup failed:', error);
        wishStatus.textContent = 'Live updates need a Supabase publishable key and Realtime enabled.';
        startFallbackPolling();
      }
    }

    loadSharedWishes();

    // A loose stream of small, glowing lanterns adds depth to the welcome sky.
    const storyLanterns = document.querySelector('#storybook-lanterns');
    for (let i = 0; i < 120; i += 1) {
      const mote = document.createElement('i');
      const progress = Math.random();
      const center = [20, 50, 80][i % 3];
      const spread = 8 + progress * 16;
      mote.style.left = `${Math.max(4, Math.min(96, center + (Math.random() - .5) * spread * 2))}%`;
      mote.style.top = `${Math.max(3, Math.min(82, 76 - progress * 72 + (Math.random() - .5) * 9))}%`;
      mote.style.setProperty('--lantern-width', `${5 + Math.random() * 3}px`);
      mote.style.setProperty('--lantern-height', `${8 + Math.random() * 5}px`);
      mote.style.setProperty('--float', `${3 + Math.random() * 6}s`);
      mote.style.animationDelay = `${-Math.random() * 6}s`;
      mote.style.opacity = `${.35 + Math.random() * .65}`;
      storyLanterns.append(mote);
    }

    document.querySelector('#make-wish').addEventListener('click', () => {
      sky.classList.add('entered');
      window.setTimeout(() => input.focus(), 450);
    });

    document.querySelector('#home-button').addEventListener('click', () => {
      sky.classList.remove('entered');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const wish = input.value.trim();
      if (!wish) return;

      // Keep stored x inside the existing database constraint; display positions
      // are spread across the full sky from each wish's stable ID above.
      const phoneSky = window.matchMedia('(max-width: 600px)').matches;
      const wishData = {
        text: wish,
        x: Number((22 + Math.random() * 74).toFixed(2)),
        rest: Number(((phoneSky ? 8 : 68) + Math.random() * (phoneSky ? 85 : 25)).toFixed(2)),
        size: 34 + Math.round(Math.random() * 14),
        sway: Number((4 + Math.random() * 2).toFixed(2)),
        delay: Number((-Math.random() * 3).toFixed(2))
      };
      try {
        const response = await fetch(wishesApi, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(wishData)
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Your wish could not be saved. Try again.');
        makeWishLantern(result, true);
        wishStatus.textContent = '';
      } catch (error) {
        wishStatus.textContent = error.message;
        return;
      }

      input.value = '';
      input.focus();
    });
  
