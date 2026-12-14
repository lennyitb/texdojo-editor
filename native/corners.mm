// Gives TeX dojo's windows macOS 26's large window corners.
//
// macOS 26 picks a window's corner radius by what is in its title bar: a plain title bar gets
// small corners (TextEdit, Terminal), a window with a toolbar gets the large ones (Finder,
// Safari), and a compact toolbar sits in between. Electron's windows have no NSToolbar, so they
// always get the small corners, and Electron has no option for one. This addon puts an empty,
// transparent NSToolbar on the window: AppKit then draws the toolbar window's corners, and the
// page still fills the whole window (Electron's hidden title bar keeps fullSizeContentView).
//
// Built by scripts/build.mjs with clang on macOS only; main.ts loads it if it is there and
// otherwise leaves windows as they are. Node-API, so one build works with any Electron version.
// Every function runs on the main thread, where Electron runs the main process's JavaScript.

#import <AppKit/AppKit.h>
#import <objc/message.h>
#include <node_api.h>
#include <string.h>

// The NSWindow behind a BrowserWindow.getNativeWindowHandle() buffer (it holds an NSView*).
static NSWindow* windowOf(napi_env env, napi_value buf) {
  void* data = nullptr;
  size_t len = 0;
  if (napi_get_buffer_info(env, buf, &data, &len) != napi_ok || len < sizeof(void*)) return nil;
  NSView* view = *(NSView* __unsafe_unretained*)data;
  if (![view isKindOfClass:[NSView class]]) return nil;
  return view.window;
}

static napi_value boolean(napi_env env, bool v) {
  napi_value r;
  napi_get_boolean(env, v, &r);
  return r;
}

static napi_value number(napi_env env, double v) {
  napi_value r;
  napi_create_double(env, v, &r);
  return r;
}

// setToolbar(handle, style): style is "unified" (large corners, Finder's), "compact" (a
// compact toolbar's corners) or "none" (takes the toolbar off). Returns false if the handle
// is not a window.
static napi_value SetToolbar(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2) return boolean(env, false);
  NSWindow* win = windowOf(env, args[0]);
  if (!win) return boolean(env, false);
  char style[16] = {0};
  size_t n = 0;
  napi_get_value_string_utf8(env, args[1], style, sizeof style, &n);

  if (strcmp(style, "none") == 0) {
    win.toolbar = nil;
    return boolean(env, true);
  }
  if (!win.toolbar) {
    NSToolbar* bar = [[NSToolbar alloc] initWithIdentifier:@"zone.lenny.texdojo.corners"];
    bar.allowsUserCustomization = NO;
    bar.autosavesConfiguration = NO;
    bar.displayMode = NSToolbarDisplayModeIconOnly;
    win.toolbar = bar;
  }
  win.toolbarStyle = strcmp(style, "compact") == 0 ? NSWindowToolbarStyleUnifiedCompact : NSWindowToolbarStyleUnified;
  // The page draws its own title bar: no title, no material, no line under the toolbar.
  win.titleVisibility = NSWindowTitleHidden;
  win.titlebarAppearsTransparent = YES;
  win.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
  win.styleMask |= NSWindowStyleMaskFullSizeContentView;
  return boolean(env, true);
}

// trafficLights(handle): where AppKit put the close button, in points from the window's
// top left: { x, y, width, height }. Undefined if the handle is not a window.
static napi_value TrafficLights(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  napi_value undef;
  napi_get_undefined(env, &undef);
  if (argc < 1) return undef;
  NSWindow* win = windowOf(env, args[0]);
  NSButton* close = [win standardWindowButton:NSWindowCloseButton];
  if (!close || !close.superview) return undef;
  NSRect r = [close.superview convertRect:close.frame toView:nil];
  CGFloat h = win.frame.size.height;
  napi_value o;
  napi_create_object(env, &o);
  napi_set_named_property(env, o, "x", number(env, r.origin.x));
  napi_set_named_property(env, o, "y", number(env, h - r.origin.y - r.size.height));
  napi_set_named_property(env, o, "width", number(env, r.size.width));
  napi_set_named_property(env, o, "height", number(env, r.size.height));
  return o;
}

// cornerRadius(handle): the corner radius AppKit draws the window with, for checks and
// tests only. AppKit has no public call for it, so this asks the private -_cornerRadius if
// the window answers it, and gives -1 if not.
static napi_value CornerRadius(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  NSWindow* win = argc ? windowOf(env, args[0]) : nil;
  SEL sel = NSSelectorFromString(@"_cornerRadius");
  if (!win || ![win respondsToSelector:sel]) return number(env, -1);
  CGFloat r = ((CGFloat(*)(id, SEL))objc_msgSend)(win, sel);
  return number(env, r);
}

static napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"setToolbar", nullptr, SetToolbar, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"trafficLights", nullptr, TrafficLights, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"cornerRadius", nullptr, CornerRadius, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof props / sizeof *props, props);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
