import base64
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image, ImageDraw
from playwright.sync_api import Page


ROOT = Path(__file__).resolve().parents[2]
INDEX_CSS = ROOT / "static" / "css" / "index.css"
THEME_CSS = INDEX_CSS.with_name("neko-ui.css")
HIT_AREA_JS = ROOT / "static" / "avatar" / "avatar-ui-buttons" / "cat-art-input.js"
EDGE_CONTROLLER_JS = HIT_AREA_JS.with_name("edge-peek-controller.js")


def _image_url(images: list[Image.Image], format: str, **options) -> str:
    buffer = BytesIO()
    images[0].save(buffer, format=format, append_images=images[1:], **options)
    return f"data:image/{format.lower()};base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _mount(page: Page, url: str, *, dwell: bool = False) -> None:
    page.route("http://localhost/cat-input", lambda route: route.fulfill(
        status=200, content_type="text/html", body="<html></html>"
    ))
    page.goto("http://localhost/cat-input", timeout=5000)
    page.set_content(f"""
        <div id="under-cat" style="position: fixed; inset: 0; pointer-events: auto"></div>
        <div id="cat" class="neko-idle-return-button-container"
             data-neko-goodbye-idle-appearance="cat" data-neko-return-visible="true"
             style="position: fixed; pointer-events: auto; left: 100px; top: 100px">
          <div class="neko-idle-return-btn" style="width: 100px; height: 100px; pointer-events: auto">
            <img class="neko-idle-return-art" src="{url}">
            <div class="neko-idle-return-hit-area" aria-hidden="true"></div>
          </div>
        </div>
        <script>
          window.received = [];
          for (const id of ['cat', 'under-cat']) {{
            for (const event of ['pointerdown', 'click']) {{
              document.getElementById(id).addEventListener(event, () => window.received.push([id, event]));
            }}
          }}
        </script>
    """)
    css = "\n".join(line for line in INDEX_CSS.read_text(encoding="utf8").splitlines() if not line.startswith("@import "))
    page.add_style_tag(content=css)
    page.add_script_tag(path=str(HIT_AREA_JS))
    page.evaluate("""(dwell) => {
        const button = document.querySelector('.neko-idle-return-btn');
        const layer = button.querySelector('.neko-idle-return-hit-area');
        window.__NEKO_DESKTOP_RUNTIME__ = { catArtPointerDwell: dwell };
        window.NekoCatArtInput.attach(button, layer);
        window.catAt = (x, y) => !!document.elementFromPoint(x, y)?.closest('#cat');
        window.nativeCatAt = (x, y) => window.NekoCatArtInput.nativeRects(layer)
            .some(r => x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
    }""", dwell)
    page.wait_for_function("document.querySelector('.neko-cat-art-frame path[d]')")


def test_cat_hit_testing_uses_alpha_and_follows_the_art_transform(page: Page) -> None:
    image = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle((1, 2, 9, 17), fill="red")
    draw.rectangle((4, 6, 6, 13), fill=(0, 0, 0, 0))
    _mount(page, _image_url([image], "PNG"))

    page.mouse.click(125, 150)  # The hole inside the otherwise opaque silhouette.
    page.mouse.click(112, 150)  # An opaque area well outside the old central band.
    assert page.evaluate("window.received") == [
        ["under-cat", "pointerdown"], ["under-cat", "click"], ["cat", "pointerdown"], ["cat", "click"],
    ]
    assert page.evaluate("[nativeCatAt(125, 150), nativeCatAt(112, 150)]") == [False, True]

    page.locator(".neko-idle-return-art").evaluate("(art) => art.style.transform = 'scaleX(-1)'")
    page.wait_for_function("getComputedStyle(document.querySelector('.neko-cat-art-frame')).transform.startsWith('matrix(-1,')", timeout=5000)
    assert page.evaluate("[catAt(188, 150), nativeCatAt(188, 150)]") == [True, True]
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]

    page.locator(".neko-idle-return-btn").evaluate("(button) => button.style.clipPath = 'polygon(0 0, 50% 0, 50% 100%, 0 100%)'")
    assert page.evaluate("[catAt(188, 150), nativeCatAt(188, 150)]") == [False, False]


def test_desktop_cat_requires_a_fresh_hover_only_when_attached_to_an_edge(page: Page) -> None:
    image = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle((1, 2, 9, 17), fill="red")
    draw.rectangle((4, 6, 6, 13), fill=(0, 0, 0, 0))
    _mount(page, _image_url([image], "PNG"), dwell=True)
    page.add_style_tag(path=str(THEME_CSS))
    page.add_script_tag(path=str(EDGE_CONTROLLER_JS))
    cue = page.locator(".neko-cat-hover-cue")
    page.evaluate("""() => {
        let now = 0;
        const container = document.querySelector('#cat');
        const button = container.querySelector('.neko-idle-return-btn');
        const controller = window.NekoEdgePeekController;
        window.beginEdge = (mode, phase) => controller.begin({button, container, mode, phase, edge: 'left'});
        window.setEdgePhase = (phase, time = now) => {
            now = time;
            controller.setPhase(button, phase);
        };
        window.clearEdge = () => controller.clear(button);
        performance.now = () => now;
        window.sample = (x, time, extra) => {
            now = time;
            window.NekoCatArtInput.sampleDesktopPointer({x, y: 150, ...extra});
        };
    }""")

    # Ordinary cat input works immediately, including while walking toward an edge.
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("beginEdge('desktop-window', 'walking')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.mouse.click(112, 150)
    assert page.evaluate("window.received.splice(0)") == [["cat", "pointerdown"], ["cat", "click"]]
    page.evaluate("setEdgePhase('peeking', -2100)")

    # A stationary cursor over the cat cannot arm the input.
    page.evaluate("for (let t = 0; t <= 600; t += 100) sample(112, t)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]

    # Time over the transparent hole does not count.
    page.evaluate("for (let t = 700; t <= 1300; t += 100) sample(125, t)")
    assert page.evaluate("[catAt(125, 150), nativeCatAt(125, 150)]") == [False, False]
    assert cue.count() == 0

    page.evaluate("sample(112, 1325); window.hoverBadge = document.querySelector('.neko-cat-hover-cue')")
    assert cue.evaluate("(badge) => getComputedStyle(badge).opacity") == "0"
    fixed_position = cue.bounding_box()
    page.evaluate("sample(112, 1375, { y: 160 })")
    assert cue.bounding_box() == fixed_position
    assert cue.evaluate("""(badge) => {
        const rect = badge.getBoundingClientRect();
        const cat = document.querySelector('#cat').getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        return rect.right < cat.left && document.elementFromPoint(x, y)?.id === 'under-cat' && !nativeCatAt(x, y);
    }""")
    # Repeated crossings keep the badge invisible, even if they span an entire dwell interval.
    page.evaluate("for (let t = 1400; t <= 1850; t += 50) sample(t % 100 === 0 ? 112 : 78, t)")
    assert cue.evaluate("""(badge) =>
        badge === window.hoverBadge && getComputedStyle(badge).opacity === '0'
            && !badge.style.getPropertyValue('--neko-cat-hover-angle')
    """)
    assert cue.bounding_box() == fixed_position
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]

    # Breaking a partial dwell reverses the progress on the same badge.
    page.evaluate("sample(112, 1900); sample(112, 2150)")
    assert cue.get_attribute("data-visible") == ""
    assert cue.evaluate("""(badge) => {
        const entrance = badge.getAnimations().find(a => a.animationName === 'neko-cat-hover-emerge');
        entrance.pause();
        entrance.currentTime = 0;
        const start = badge.getBoundingClientRect();
        const originX = start.left + start.width / 2;
        const originY = start.top + start.height / 2;
        entrance.finish();
        const end = badge.getBoundingClientRect();
        const cat = document.querySelector('#cat').getBoundingClientRect();
        return originX >= 102 && originX < 120 && originY >= 110 && originY < 190
            && start.width < end.width && end.right < cat.left;
    }""")
    assert cue.evaluate("""(badge) => {
        getComputedStyle(badge).getPropertyValue('--neko-cat-hover-angle');
        const transition = badge.getAnimations().find(a => a.transitionProperty === '--neko-cat-hover-angle');
        transition?.finish();
        return getComputedStyle(badge, '::before').getPropertyValue('--neko-cat-hover-angle').trim();
    }""") == "75.25deg"
    page.evaluate("sample(125, 2175)")
    assert cue.evaluate("""(badge) => {
        getComputedStyle(badge).getPropertyValue('--neko-cat-hover-angle');
        const transition = badge.getAnimations().find(a => a.transitionProperty === '--neko-cat-hover-angle');
        return badge === window.hoverBadge && transition?.effect.getKeyframes().at(-1)['--neko-cat-hover-angle'] === '0deg';
    }""")
    page.evaluate("for (let t = 2200; t <= 2600; t += 100) sample(112, t); sample(112, 2699)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]
    assert cue.get_attribute("data-ready") is None
    page.mouse.move(112, 150)
    page.mouse.down()
    page.mouse.move(115, 150)
    page.mouse.up()
    assert page.evaluate("window.received") == [["under-cat", "pointerdown"], ["under-cat", "click"]]

    page.evaluate("sample(112, 2700)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    assert cue.get_attribute("data-ready") == ""
    assert page.evaluate("getComputedStyle(document.elementFromPoint(112, 150)).cursor") == "grab"
    page.evaluate("sample(125, 2750)")
    assert page.evaluate("[catAt(125, 150), nativeCatAt(125, 150), nativeCatAt(112, 150)]") == [False, False, True]
    assert cue.count() == 1
    page.evaluate("sample(112, 2800)")
    page.mouse.click(112, 150)
    assert page.evaluate("window.received.slice(-2)") == [["cat", "pointerdown"], ["cat", "click"]]
    assert cue.count() == 0

    # Returning after the two-second grace period starts a fresh dwell.
    page.evaluate("sample(125, 2850); sample(125, 4699)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("sample(112, 4700)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]

    # Entering with a game button pressed cannot arm a new gesture.
    page.evaluate("for (let t = 4800; t <= 5400; t += 100) sample(112, t, { mouseButtonDown: true })")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]
    page.evaluate("for (let t = 5500; t <= 6000; t += 100) sample(113, t)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("sample(113, 6050, { overChatWindow: true })")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]
    assert cue.count() == 0
    page.evaluate("sample(113, 6100)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]

    # An accepted press keeps the drag alive past the end of the grace period.
    page.mouse.down()
    page.locator("#cat").evaluate("(e) => e.dataset.dragging = 'pending'")
    page.evaluate("sample(125, 8050, { mouseButtonDown: true })")
    assert page.evaluate("nativeCatAt(112, 150)")
    page.mouse.up()
    page.locator("#cat").evaluate("(e) => e.dataset.dragging = 'false'")
    page.evaluate("sample(125, 8100)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [False, False]

    # Walking away restores ordinary input. Every attached mode starts with a regrab window.
    page.evaluate("setEdgePhase('leaving')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("beginEdge('drag-edge', 'peeking')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("beginEdge('top-edge', 'peeking')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("setEdgePhase('dropping')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("beginEdge('live2d-edge-peek', 'peeking')")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]
    page.evaluate("clearEdge()")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150)]") == [True, True]

    page.emulate_media(reduced_motion="reduce")
    page.locator("#cat").evaluate("(cat) => cat.style.left = '0px'")
    page.evaluate("beginEdge('drag-edge', 'peeking'); sample(25, 10100); sample(12, 10150)")
    assert cue.evaluate("""(badge) =>
        badge.getBoundingClientRect().left > document.querySelector('#cat').getBoundingClientRect().right
            && getComputedStyle(badge).transitionProperty === 'none'
    """)
    page.evaluate("for (let t = 10250; t <= 10650; t += 100) sample(12, t)")
    assert cue.evaluate("(badge) => getComputedStyle(badge).animationName") == "neko-cat-hover-fade"
    assert page.evaluate("[catAt(12, 150), nativeCatAt(12, 150)]") == [True, True]
    page.evaluate("sample(12, 12700)")
    assert page.evaluate("nativeCatAt(12, 150)")
    page.evaluate("sample(25, 12800)")
    assert not page.evaluate("nativeCatAt(12, 150)")
    page.emulate_media(reduced_motion="no-preference")
    page.evaluate("sample(12, 12900); sample(12, 13075)")
    assert cue.evaluate("(badge) => getComputedStyle(badge).opacity") == "0"
    page.evaluate("sample(12, 13080)")
    assert cue.evaluate("""(badge) => {
        getComputedStyle(badge).opacity;
        window.hoverEntrance = badge.getAnimations().find(a => a.animationName === 'neko-cat-hover-emerge');
        window.hoverEntrance.finish();
        badge.getAnimations().find(a => a.transitionProperty === 'opacity')?.finish();
        return getComputedStyle(badge).opacity;
    }""") == "1"

    # A brief trip through blank space leaves the shown badge at full opacity.
    page.evaluate("sample(25, 13100); sample(25, 13300); sample(25, 13500); sample(12, 13510)")
    assert cue.evaluate("""(badge) =>
        getComputedStyle(badge).opacity === '1' && badge.getAnimations().includes(window.hoverEntrance)
    """)
    page.evaluate("sample(25, 13550); sample(25, 13750); sample(25, 13969)")
    assert cue.evaluate("(badge) => getComputedStyle(badge).opacity") == "1"
    page.evaluate("sample(25, 13970)")
    assert cue.evaluate("""(badge) => {
        getComputedStyle(badge).opacity;
        return badge.getAnimations().some(a =>
            a.transitionProperty === 'opacity' && a.effect.getKeyframes().at(-1).opacity === '0');
    }""")
    page.evaluate("sample(25, 14109)")
    assert cue.count() == 1
    page.evaluate("sample(25, 14110)")
    assert cue.count() == 0


def test_freshly_docked_cat_can_be_grabbed_again_before_hover_is_required(page: Page) -> None:
    image = Image.new("RGBA", (20, 20))
    ImageDraw.Draw(image).rectangle((1, 2, 8, 17), fill="red")
    _mount(page, _image_url([image], "PNG"), dwell=True)
    page.add_script_tag(path=str(EDGE_CONTROLLER_JS))
    page.evaluate("""() => {
        let now = 0;
        const container = document.querySelector('#cat');
        const button = container.querySelector('.neko-idle-return-btn');
        const controller = window.NekoEdgePeekController;
        performance.now = () => now;
        window.edgePeekLockEnabled = true;
        controller.begin({button, container, mode: 'drag-edge', phase: 'peeking', edge: 'left'});
        window.dragBlocked = () => controller.shouldBlockReturnBallDrag(button, container);
        window.sample = (x, time) => {
            now = time;
            window.NekoCatArtInput.sampleDesktopPointer({x, y: 150});
        };
    }""")

    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150), dragBlocked()]") == [True, True, False]
    assert page.evaluate("[catAt(165, 150), nativeCatAt(165, 150)]") == [False, False]
    page.mouse.move(112, 150)
    page.mouse.down()
    assert page.evaluate("window.received[0]") == ["cat", "pointerdown"]
    page.mouse.up()
    assert page.locator(".neko-cat-hover-cue").count() == 0

    page.evaluate("sample(112, 1999)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150), dragBlocked()]") == [True, True, False]
    page.evaluate("sample(112, 2000)")
    assert page.evaluate("[catAt(112, 150), nativeCatAt(112, 150), dragBlocked()]") == [False, False, True]


@pytest.mark.parametrize("format", ["GIF", "WEBP"])
def test_animation_hit_area_comes_from_the_frame_being_drawn(page: Page, format: str) -> None:
    left = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    right = Image.new("RGBA", (20, 20), (0, 0, 0, 0))
    ImageDraw.Draw(left).rectangle((1, 1, 8, 18), fill="red")
    ImageDraw.Draw(right).rectangle((11, 1, 18, 18), fill="red")
    _mount(page, _image_url([left, right], format, save_all=True, duration=300, loop=0, disposal=2))
    for x, other_x, source_x in [(120, 180, 4), (180, 120, 16)]:
        page.wait_for_function("""({ x, otherX, sourceX }) => {
            const canvas = document.querySelector('.neko-cat-art-frame canvas');
            return canvas.getContext('2d').getImageData(sourceX, 10, 1, 1).data[3] > 0
                && catAt(x, 150) && nativeCatAt(x, 150) && !catAt(otherX, 150) && !nativeCatAt(otherX, 150);
        }""", arg={"x": x, "otherX": other_x, "sourceX": source_x})
