(function () {
    'use strict';

    const overlays = new WeakMap();
    const svgNamespace = 'http://www.w3.org/2000/svg';
    const hoverDelayMs = 500;
    const hoverHoldMs = 2000;
    const edgeEntryGraceMs = 2000;
    const cueRevealMs = 180;
    const cueLingerMs = 420;
    const cueFadeMs = 140;
    const cueProgressAngle = '--neko-cat-hover-angle';
    const cueVisible = 'data-visible';
    const maxHoverDrift = 6;
    const maxSampleGapMs = 250;
    const hoverRequired = 'data-neko-cat-hover-required';
    const hoverReady = 'data-neko-cat-hover-ready';
    const edgeEntryReady = 'data-neko-cat-edge-entry-ready';
    const changed = () => window.dispatchEvent(new Event('neko:cat-hit-area-change'));
    let hover = null;
    let previousPointer = null;

    function startHover(layer, x, y, now) {
        const cue = document.createElement('div');
        cue.className = 'neko-cat-hover-cue';
        cue.setAttribute('aria-hidden', 'true');
        // Anchor to the cat so a new hover attempt keeps the cue in the same place.
        const bounds = layer.getBoundingClientRect();
        const left = bounds.left - 22;
        const right = bounds.right + 22;
        const cueX = left >= 20 ? left : right;
        const cueY = bounds.top + bounds.height * 0.3;
        cue.style.setProperty('--neko-cat-hover-x', `${cueX}px`);
        cue.style.setProperty('--neko-cat-hover-y', `${cueY}px`);
        cue.style.setProperty('--neko-cat-hover-hold', `${hoverHoldMs}ms`);
        cue.style.setProperty('--neko-cat-hover-fade', `${cueFadeMs}ms`);
        document.body.appendChild(cue);
        hover = { layer, x, y, since: now, cue };
    }

    function revealCue(layer, cue) {
        const bounds = cue.getBoundingClientRect();
        const centerX = bounds.left + bounds.width / 2;
        const centerY = bounds.top + bounds.height / 2;
        const raster = pixelRaster(layer);
        if (raster) {
            const { left, top, width, height, rgba } = raster;
            let nearest = Infinity;
            let originX = centerX;
            let originY = centerY;
            // Start on the painted silhouette, including when the cat is clipped at an edge.
            for (let row = 0; row < height; row++) {
                const y = top + row + 0.5;
                for (let column = 0; column < width; column++) {
                    if (!rgba[(row * width + column) * 4 + 3]) continue;
                    const x = left + column + 0.5;
                    const distance = (x - centerX) ** 2 + (y - centerY) ** 2;
                    if (distance >= nearest) continue;
                    nearest = distance;
                    originX = x;
                    originY = y;
                }
            }
            cue.style.setProperty('--neko-cat-hover-from-x', `${originX - centerX}px`);
            cue.style.setProperty('--neko-cat-hover-from-y', `${originY - centerY}px`);
        }
        cue.setAttribute(cueVisible, '');
    }

    function pauseHover(now) {
        if (!hover || hover.leftAt !== undefined) return;
        hover.leftAt = now;
        hover.cue.style.removeProperty(cueProgressAngle);
    }

    function fadePausedCue(now) {
        if (hover?.leftAt === undefined || now - hover.leftAt < cueLingerMs) return;
        if (hover.cue.hasAttribute(cueVisible)) {
            hover.cue.removeAttribute(cueVisible);
            hover.fadeStartedAt = now;
        } else if (hover.fadeStartedAt === undefined || now - hover.fadeStartedAt >= cueFadeMs) {
            endHover();
        }
    }

    function endHover() {
        if (!hover) return;
        const { layer, cue, edgeEntryTimer } = hover;
        hover = null;
        clearTimeout(edgeEntryTimer);
        cue?.remove();
        layer.removeAttribute(edgeEntryReady);
        if (layer.hasAttribute(hoverReady)) {
            layer.removeAttribute(hoverReady);
            changed();
        }
    }

    function allowsPointerInput(target) {
        if (target?.closest?.('.neko-idle-thought-bubble')) return true;
        const layer = target?.closest?.('[data-neko-goodbye-idle-appearance="cat"]')
            ?.querySelector('.neko-idle-return-hit-area');
        return !layer?.hasAttribute(hoverRequired) || layer.hasAttribute(hoverReady);
    }

    function isCatDragActive(layer) {
        return !!layer.closest('[data-dragging="pending"], [data-dragging="true"]');
    }

    function beginEdgeEntryGrace(layer, overlay) {
        if (!overlay.edgeEntryPending || !layer.getClientRects().length
            || getComputedStyle(layer).visibility !== 'visible') return;
        overlay.edgeEntryPending = false;
        endHover();
        const entry = { layer, edgeEntry: true, readyUntil: performance.now() + edgeEntryGraceMs };
        hover = entry;
        entry.edgeEntryTimer = setTimeout(() => {
            if (hover === entry && !isCatDragActive(layer)) endHover();
        }, edgeEntryGraceMs);
        layer.setAttribute(edgeEntryReady, '');
        layer.setAttribute(hoverReady, '');
        changed();
    }

    function canRedragDuringEdgeEntry(target) {
        if (!hover?.edgeEntry || performance.now() >= hover.readyUntil) return false;
        const { layer } = hover;
        return layer.hasAttribute(hoverReady)
            && target?.closest?.('.neko-idle-return-button-container')
                === layer.closest('.neko-idle-return-button-container');
    }

    function setEdgeAttached(button, attached) {
        const layer = button.querySelector('.neko-idle-return-hit-area');
        const overlay = overlays.get(layer);
        if (!overlay?.dwellSupported || layer.hasAttribute(hoverRequired) === attached) return;
        layer.toggleAttribute(hoverRequired, attached);
        if (hover?.layer === layer) endHover();
        overlay.edgeEntryPending = attached;
        beginEdgeEntryGrace(layer, overlay);
        changed();
    }

    function sampleDesktopPointer(point) {
        if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
            previousPointer = null;
            if (!hover?.edgeEntry) endHover();
            return;
        }
        const now = performance.now();
        const x = point.screenX ?? point.x;
        const y = point.screenY ?? point.y;
        const moved = previousPointer && (x !== previousPointer.x || y !== previousPointer.y);
        const interrupted = previousPointer && now - previousPointer.at > maxSampleGapMs;
        previousPointer = { x, y, at: now };

        const covered = point.overChatWindow || point.overCoveringAppWindow;
        if (hover?.readyUntil) {
            const { layer, cue, readyUntil } = hover;
            if (layer.isConnected) {
                // A press that began on the cat keeps ownership until its drag ends.
                if (!covered && (point.nativeInputCaptureActive || isCatDragActive(layer))) {
                    cue?.remove();
                    return;
                }
                const overArt = !covered && containsPaintedPixel(layer, point);
                const stayedOverArt = !hover.edgeEntry && hover.overArt && overArt;
                hover.overArt = overArt;
                if (now < readyUntil || stayedOverArt) {
                    if (covered) cue?.remove();
                    // App windows keep priority without consuming the cat's remaining grace period.
                    const acceptsInput = !covered;
                    if (layer.hasAttribute(hoverReady) !== acceptsInput) {
                        layer.toggleAttribute(hoverReady, acceptsInput);
                        changed();
                    }
                    return;
                }
            }
            endHover();
        }
        if (covered || point.mouseButtonDown) {
            endHover();
            return;
        }
        fadePausedCue(now);
        if (interrupted) pauseHover(now);

        const layer = hover && containsPaintedPixel(hover.layer, point)
            ? hover.layer
            : [...document.querySelectorAll(`.neko-idle-return-hit-area[${hoverRequired}]`)]
                .find(candidate => candidate !== hover?.layer && containsPaintedPixel(candidate, point));
        if (!layer) {
            pauseHover(now);
            return;
        }
        if (layer !== hover?.layer) {
            endHover();
            // A roaming cat can pass under an idle mouse without arming itself.
            if (moved) startHover(layer, x, y, now);
            return;
        }
        if (hover.leftAt !== undefined && !moved) return;
        if (hover.leftAt !== undefined || Math.hypot(x - hover.x, y - hover.y) > maxHoverDrift) {
            Object.assign(hover, { x, y, since: now, leftAt: undefined, fadeStartedAt: undefined });
            hover.cue.style.removeProperty(cueProgressAngle);
            return;
        }
        const elapsed = now - hover.since;
        if (elapsed >= hoverDelayMs) {
            hover.readyUntil = now + hoverHoldMs;
            hover.overArt = true;
            layer.setAttribute(hoverReady, '');
            hover.cue.setAttribute('data-ready', '');
            changed();
        } else if (elapsed >= cueRevealMs) {
            if (!hover.cue.hasAttribute(cueVisible)) revealCue(layer, hover.cue);
            // Leave a visible gap until the input gate actually opens.
            const progress = (elapsed - cueRevealMs) / (hoverDelayMs - cueRevealMs);
            hover.cue.style.setProperty(cueProgressAngle, `${344 * progress}deg`);
        }
    }

    function opaqueRects(rgba, width, height, step = 1) {
        const rects = [];
        let previous = new Map();
        for (let y = 0; y < height; y += step) {
            const row = new Map();
            let start = -1;
            for (let x = 0; x < width + step; x += step) {
                let opaque = x < width;
                // A larger native cell is included only if every pixel it covers is visible.
                for (let dy = y; opaque && dy < Math.min(y + step, height); dy++) {
                    for (let dx = x; dx < Math.min(x + step, width); dx++) {
                        if (!rgba[(dy * width + dx) * 4 + 3]) { opaque = false; break; }
                    }
                }
                if (opaque && start < 0) start = x;
                if (opaque || start < 0) continue;
                const runWidth = Math.min(x, width) - start;
                const key = `${start}:${runWidth}`;
                const rowHeight = Math.min(step, height - y);
                const rect = previous.get(key) || { x: start, y, width: runWidth, height: 0 };
                if (!rect.height) rects.push(rect);
                rect.height += rowHeight;
                row.set(key, rect);
                start = -1;
            }
            previous = row;
        }
        return rects;
    }

    function createFrame(art, layer) {
        const surface = document.createElement('div');
        surface.className = 'neko-cat-art-frame';
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { willReadFrequently: true });
        const svg = document.createElementNS(svgNamespace, 'svg');
        const shape = document.createElementNS(svgNamespace, 'path');
        const anchors = Array.from({ length: 3 }, () => {
            const anchor = document.createElementNS(svgNamespace, 'rect');
            anchor.setAttribute('width', '1');
            anchor.setAttribute('height', '1');
            anchor.setAttribute('fill', 'none');
            return anchor;
        });
        svg.append(shape, ...anchors);
        surface.append(canvas, svg);
        layer.appendChild(surface);
        const abort = new AbortController();
        const frame = { art, canvas, svg, surface, anchors, revision: 0, url: art.src };
        let decoder;
        let timer;

        function restoreImage() {
            canvas.style.visibility = 'hidden';
            art.removeAttribute('data-neko-cat-frame-rendered');
        }

        function paint(source, width, height) {
            if (canvas.width !== width || canvas.height !== height || !frame.revision) {
                canvas.width = width;
                canvas.height = height;
                svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
                [[0, 0], [width, 0], [0, height]].forEach(([x, y], index) => {
                    anchors[index].setAttribute('x', x - 0.5);
                    anchors[index].setAttribute('y', y - 0.5);
                });
            }
            context.clearRect(0, 0, width, height);
            context.drawImage(source, 0, 0);
            const path = opaqueRects(context.getImageData(0, 0, width, height).data, width, height)
                .map(r => `M${r.x} ${r.y}h${r.width}v${r.height}h-${r.width}Z`).join('');
            if (shape.getAttribute('d') !== path) {
                shape.setAttribute('d', path);
                frame.revision++;
                changed();
            }
            art.setAttribute('data-neko-cat-frame-rendered', '');
        }

        void (async () => {
            try {
                // The HTML image supplies an immediate frame while the animated decoder starts.
                paint(art, art.naturalWidth, art.naturalHeight);
                if (!window.ImageDecoder) {
                    restoreImage();
                    return;
                }
                const response = await fetch(frame.url, { signal: abort.signal });
                if (!response.ok) {
                    restoreImage();
                    return;
                }
                const type = response.headers.get('content-type')?.split(';')[0];
                if (!type || !await ImageDecoder.isTypeSupported(type)) {
                    restoreImage();
                    return;
                }
                const data = await response.arrayBuffer();
                if (abort.signal.aborted) return;
                decoder = new ImageDecoder({ data, type });
                await decoder.tracks.ready;
                if (abort.signal.aborted) return;
                const track = decoder.tracks.selectedTrack;
                if (!track || track.frameCount <= 1) {
                    decoder.close();
                    decoder = null;
                    return;
                }
                let index = 0;
                let repetitions = 0;
                let nextFrameAt = 0;
                const advance = async () => {
                    let image;
                    try {
                        if (!art.isConnected) {
                            frame.dispose();
                            return;
                        }
                        ({ image } = await decoder.decode({ frameIndex: index }));
                        if (abort.signal.aborted) return;
                        paint(image, image.displayWidth, image.displayHeight);
                        const duration = Math.max(10, (image.duration || 100000) / 1000);
                        const now = performance.now();
                        nextFrameAt = nextFrameAt && nextFrameAt > now - duration ? nextFrameAt + duration : now + duration;
                        index++;
                        if (index === track.frameCount) {
                            if (repetitions++ >= track.repetitionCount) {
                                decoder.close();
                                decoder = null;
                                return;
                            }
                            index = 0;
                        }
                        timer = setTimeout(advance, Math.max(0, nextFrameAt - now));
                    } catch (_) {
                        decoder?.close();
                        decoder = null;
                        if (!abort.signal.aborted) restoreImage();
                    } finally {
                        image?.close();
                    }
                };
                await advance();
            } catch (_) {
                decoder?.close();
                decoder = null;
                if (!abort.signal.aborted) restoreImage();
            }
        })();
        frame.dispose = () => {
            abort.abort();
            clearTimeout(timer);
            decoder?.close();
            decoder = null;
            art.removeAttribute('data-neko-cat-frame-rendered');
            surface.remove();
            changed();
        };
        return frame;
    }

    function syncPlacement(frame) {
        const { art, surface, canvas, svg } = frame;
        const style = getComputedStyle(art);
        const width = art.offsetWidth;
        const height = art.offsetHeight;
        const scale = Math.min(width / canvas.width, height / canvas.height);
        const imageWidth = canvas.width * scale;
        const imageHeight = canvas.height * scale;
        const bottomAligned = style.objectPosition.endsWith('100%') || style.objectPosition.endsWith(' bottom');
        const placements = {
            left: `${art.offsetLeft}px`, top: `${art.offsetTop}px`, width: `${width}px`, height: `${height}px`,
            transform: style.transform, transformOrigin: style.transformOrigin, zIndex: style.zIndex,
            opacity: style.opacity, filter: style.filter, visibility: style.visibility,
        };
        const fit = {
            left: `${(width - imageWidth) / 2}px`,
            top: `${(height - imageHeight) * (bottomAligned ? 1 : 0.5)}px`,
            width: `${imageWidth}px`, height: `${imageHeight}px`,
        };
        const key = JSON.stringify([placements, fit]);
        if (frame.placementKey !== key) {
            frame.placementKey = key;
            Object.assign(surface.style, placements);
            Object.assign(canvas.style, fit);
            Object.assign(svg.style, fit);
            svg.style.visibility = Number(style.opacity) === 0 ? 'hidden' : 'inherit';
            changed();
        }
    }

    function attach(button, layer) {
        const container = button.parentElement;
        if (!container) return;
        const frames = new Map();
        const dwellSupported = window.__NEKO_DESKTOP_RUNTIME__?.catArtPointerDwell
            && matchMedia('(any-pointer: fine)').matches;
        const overlay = { frames, raster: null, dwellSupported };
        overlays.set(layer, overlay);
        container.setAttribute('data-neko-cat-art-input', '');
        if (dwellSupported) {
            const guard = event => {
                if ((event.type === 'click' && event.detail === 0) || allowsPointerInput(event.target)) {
                    if (event.type === 'pointerdown' && hover?.layer === layer && layer.hasAttribute(hoverReady)) {
                        hover.cue?.remove();
                    }
                    return;
                }
                event.preventDefault();
                event.stopImmediatePropagation();
            };
            for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
                container.addEventListener(type, guard, { capture: true, passive: false });
            }
        }
        let animation;
        const observer = new MutationObserver(records => {
            if (records.some(({ target, attributeName }) => target === container || target === button
                || (attributeName !== 'data-neko-cat-frame-rendered' && target.matches?.('img.neko-idle-return-art')))) {
                schedule();
            }
        });
        const resize = new ResizeObserver(schedule);
        function schedule() {
            if (!animation) animation = requestAnimationFrame(update);
        }
        function update() {
            animation = 0;
            const active = button.isConnected && getComputedStyle(layer).display !== 'none'
                && getComputedStyle(container).visibility === 'visible';
            if (!active && hover?.layer === layer) endHover();
            if (active) beginEdgeEntryGrace(layer, overlay);
            const images = active ? [...button.querySelectorAll('img.neko-idle-return-art')] : [];
            for (const [art, frame] of frames) {
                if (!images.includes(art) || frame.url !== art.src || !art.complete) {
                    frame.dispose();
                    resize.unobserve(art);
                    frames.delete(art);
                }
            }
            for (const art of images) {
                if (!art.complete || !art.naturalWidth) continue;
                if (!frames.has(art)) {
                    frames.set(art, createFrame(art, layer));
                    resize.observe(art);
                }
                syncPlacement(frames.get(art));
            }
            if (!button.isConnected) {
                observer.disconnect();
                resize.disconnect();
            } else if (images.some(art => art.getAnimations().some(effect => effect.playState === 'running'))) {
                schedule();
            }
        }
        observer.observe(container, {
            attributes: true,
            childList: true,
            subtree: true,
        });
        button.addEventListener('load', schedule, true);
        resize.observe(button);
        schedule();
    }

    function pixelRaster(layer, point) {
        const overlay = overlays.get(layer);
        if (!overlay || !layer.isConnected || getComputedStyle(layer).display === 'none') return null;
        const frames = [...overlay.frames.values()].filter(frame =>
            frame.revision && getComputedStyle(frame.surface).visibility === 'visible'
            && Number(frame.surface.style.opacity) > 0);
        if (!frames.length) return null;
        const boxes = frames.map(frame => frame.svg.getBoundingClientRect());
        const left = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.left))));
        const top = Math.max(0, Math.floor(Math.min(...boxes.map(box => box.top))));
        const right = Math.min(document.documentElement.clientWidth, Math.ceil(Math.max(...boxes.map(box => box.right))));
        const bottom = Math.min(document.documentElement.clientHeight, Math.ceil(Math.max(...boxes.map(box => box.bottom))));
        if (right <= left || bottom <= top) return null;
        if (point && (point.x < left || point.x >= right || point.y < top || point.y >= bottom)) return null;

        const button = layer.parentElement;
        const clip = getComputedStyle(button).clipPath;
        // Measure the transformed SVG axes in window coordinates, including HTML ancestor transforms.
        const matrices = frames.map(frame => {
            const [origin, xAxis, yAxis] = frame.anchors.map(anchor => {
                const rect = anchor.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            });
            return [(xAxis.x - origin.x) / frame.canvas.width, (xAxis.y - origin.y) / frame.canvas.width,
                (yAxis.x - origin.x) / frame.canvas.height, (yAxis.y - origin.y) / frame.canvas.height, origin.x, origin.y];
        });
        const key = JSON.stringify([left, top, right, bottom, clip,
            button.getBoundingClientRect().toJSON(), matrices, frames.map(frame => [frame.url, frame.revision])]);
        if (overlay.raster?.key === key) return overlay.raster;
        const mask = document.createElement('canvas');
        mask.width = right - left;
        mask.height = bottom - top;
        const context = mask.getContext('2d', { willReadFrequently: true });
        // The window-edge clip paths are polygons in button coordinates.
        if (clip.startsWith('polygon(')) {
            const bounds = button.getBoundingClientRect();
            const points = clip.slice(8, -1).split(',').map(point => point.trim().split(/\s+/));
            if (points.every(point => point.length === 2)) {
                context.beginPath();
                points.forEach(([x, y], index) => {
                    const px = (x.endsWith('%') ? parseFloat(x) * bounds.width / 100 : parseFloat(x)) + bounds.left - left;
                    const py = (y.endsWith('%') ? parseFloat(y) * bounds.height / 100 : parseFloat(y)) + bounds.top - top;
                    if (index) context.lineTo(px, py);
                    else context.moveTo(px, py);
                });
                context.closePath();
                context.clip();
            }
        }
        frames.forEach((frame, index) => {
            const [a, b, c, d, x, y] = matrices[index];
            context.setTransform(a, b, c, d, x - left, y - top);
            context.drawImage(frame.canvas, 0, 0);
        });
        const { width, height, data: rgba } = context.getImageData(0, 0, mask.width, mask.height);
        overlay.raster = { key, left, top, width, height, rgba, nativeRects: new Map() };
        return overlay.raster;
    }

    function containsPaintedPixel(layer, point) {
        const raster = pixelRaster(layer, point);
        if (!raster) return false;
        const x = Math.floor(point.x) - raster.left;
        const y = Math.floor(point.y) - raster.top;
        return raster.rgba[(y * raster.width + x) * 4 + 3] !== 0;
    }

    function nativeRects(layer, budget = 96) {
        if (budget < 1 || (layer.hasAttribute(hoverRequired) && !layer.hasAttribute(hoverReady))) return [];
        const raster = pixelRaster(layer);
        if (!raster) return [];
        const cached = raster.nativeRects.get(budget);
        if (cached) return cached;
        const { rgba, left, top, width, height } = raster;
        let rects = opaqueRects(rgba, width, height);
        for (let step = 2; rects.length > budget && step <= 8; step++) {
            rects = opaqueRects(rgba, width, height, step);
        }
        rects = rects.slice(0, budget).map(r => ({ ...r, x: r.x + left, y: r.y + top }));
        raster.nativeRects.set(budget, rects);
        return rects;
    }

    window.NekoCatArtInput = Object.freeze({
        attach, nativeRects, sampleDesktopPointer, allowsPointerInput, canRedragDuringEdgeEntry, setEdgeAttached,
    });
})();
