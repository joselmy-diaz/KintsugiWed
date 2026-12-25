// Autocompletado básico para Kintsugi (.pz) y Trama (.trama).
// Sin dependencias: VS Code carga este archivo tal cual.
const vscode = require('vscode');
const { activateDaemon } = require('./daemon');

// --- Datos del lenguaje ------------------------------------------------------

// Plugin daemon (estado global; cada clave necesita su !# permission).
// Los nombres en español (demonio.leer, !# permiso estado.leer...) siguen
// valiendo como alias, pero no se sugieren.
const DAEMON = {
    read: ['key', 'Value of a global state key (null if it does not exist). Needs !# permission state.read'],
    write: ['key, value', 'Stores a value in the global state. Needs !# permission state.write (except in its own namespace)'],
    delete: ['key', 'Deletes a key. Needs !# permission state.delete (except in its own namespace)'],
    wait: ['key, seconds', 'Waits until the key changes and returns its value (null on timeout)'],
    scripts: ['', 'Daemon scripts and their state. Needs !# permission scripts.view'],
    namespace: ['', 'Own prefix of the script: its name (installed) or tmp.<pid> (not installed)'],
    connected: ['', 'true if there is a connection to the daemon'],
    connect: ['"wss://host:port/", token', 'Use the daemon of another machine through its kintsugi-gateway, with a remote token (kintsugictl remote add there; without it, KINTSUGI_REMOTE_TOKEN); true if accepted'],
    close: ['', 'Stop using the remote daemon (back to the daemon of this machine)'],
    info: ['', 'The remote connection: {url, name, expires, permissions} (null without one)'],
    modules: ['', 'Daemon modules: [{name, state, exports, calls}] (empty without the daemon)'],
    module_exists: ['name', 'true if the daemon has that module installed'],
    memory: ['"name", "variable"', 'Memory of the daemon VMs: daemon.memory() = {root, scripts}; daemon.memory("name") = its globals {var: {type, value}} (needs !# permission memory.read)'],
    memory_set: ['"name", "variable", value', 'Change a global variable of a running daemon script; true if it worked (needs !# permission memory.write)'],
};

const PERMISSIONS = ['state.read', 'state.write', 'state.delete', 'scripts.view', 'scripts.control', 'modules.use',
    'memory.read', 'memory.write'];

const CONSOLE = {
    log: ['values...', 'Prints values to the console separated by spaces'],
    color: ['color, text', 'Prints in color. Colors: red, green, yellow, blue, magenta, cyan, white'],
    error: ['message', 'Prints an error message in red with the ❌ prefix'],
    warn: ['message', 'Prints a warning in yellow with the ⚠️ prefix'],
    success: ['message', 'Prints a success message in green with the ✅ prefix'],
    info: ['message', 'Prints an info message in cyan with the ℹ️ prefix'],
    debug: ['message', 'Prints a debug message in magenta with the 🐛 prefix'],
    separator: ['width, char', 'Prints a divider line'],
    title: ['text', 'Prints a title inside a box'],
    clear: ['', 'Clears the console'],
    timestamp: ['message', 'Prints with a timestamp [HH:MM:SS]'],
    table: ['array', 'Prints an array as a table'],
    progress: ['current, total', 'Shows a progress bar'],
    json: ['object', 'Prints an object as colored JSON'],
    write: ['values...', 'Prints without a line break at the end'],
    stderr: ['values...', 'Prints to stderr with a line break'],
    stderr_write: ['values...', 'Prints to stderr without a line break'],
    input: ['"prompt", {hidden}', 'Reads a line (null at the end of the input); {hidden: true} does not show what is typed'],
    key: ['seconds', 'Waits for a key (after console.raw()): "up", "enter", "escape" or the character; null if none'],
    raw: ['on', 'Keys one by one, without showing them (console.raw(false) goes back)'],
    tty: ['"stdout"', 'true if "stdin", "stdout" or "stderr" is a terminal'],
    width: ['', 'Columns of the terminal (80 if it is not a terminal)'],
};

const TRAMA = {
    window: ['App, {title, width, height}', 'Opens a window with the view (component function, Trama object, or the path of a .trama page that uses the program\'s variables, functions and components: trama.window("app.trama")). Options: title, width, height, theme, frames, capture, values'],
    screen: ['App, {title}', 'Shows the view on the whole screen; without a desktop (no X or Wayland) it draws with KMS/DRM. Ctrl+Q closes. Options: title, theme, frames, capture, driver'],
    each: ['list, Component', 'Calls Component(item, index) for each element (same as list.map((x, i) => Component(x, i)))'],
    watch: ['"variable", function', 'Calls function(new, old) when the global variable changes'],
    element: ['tag, attributes, children', 'Creates a Trama object (what the <tag> markup generates)'],
    markup: ['view', 'Returns the view document as .trama text'],
    check: ['view', 'true if the view is a valid Trama document'],
    validate: ['view', '{ok: true}, or {ok: false, error} with the file, line and component of the element that fails'],
    parse: ['text, path', 'Parses .trama markup into a Trama object, or {error, line} if it is not valid'],
    components: ['source', 'The <component> elements of a .trama file (path or markup) as tags: var ui = trama.components("ui.trama"); <ui.Card/> (also in the pages the program opens)'],
    route: ['', 'Where the program is: {path, parts, query, text, back, forward}'],
    go: ['"/route", {query, replace}', 'Goes to a route: "/notes/3?tab=all" or ["notes", name]; true if it changed'],
    match: ['"/notes/:id"', 'The parts of the route if it has that form ({id}), or null'],
    back: ['', 'Goes back to the previous route (also Alt+Left)'],
    forward: ['', 'Goes forward again (also Alt+Right)'],
    measure: ['text, {size, font}', 'Size of a line of text in the open window: {width, height} (null without a window)'],
    replay: ['"id"', 'Restarts the animate-* and enter-* animations of the element with that id and everything inside it'],
    load: ['source, values', 'A .trama page (path or markup) as part of the view: bind, onClick and <Uppercase/> name the program\'s globals; values fills {name}'],
};

const VM = {
    version: ['', 'Kintsugi version'],
    info: ['', 'Fixed data of the VM: version, api_version, value_model, platform, plugins_dir, in_daemon, jit'],
    modules: ['', 'Loaded modules: [{name, plugin, functions}]'],
    functions: ['module', 'Functions of a module: [{name, description, args}] (null if it does not exist)'],
    has: ['"module.function"', 'true if the function exists: vm.has("console.log"), vm.has("print")'],
    state: ['', 'Live state: stack_depth, call_depth, pending_waiters, vm_tasks, workers, waiters_active, memory_kb, jit_loops...'],
    run: ['code, {timeout, window, dir}', 'Runs Kintsugi code in another process: a waiter with {ok, output, code, timed_out}'],
    memory: ['"name"', 'Root memory of this process: vm.memory() = [{name, type}]; vm.memory("name") = that value (not in installed scripts)'],
    memory_set: ['"name", value', 'Put a value in the root memory of this process; true if it worked'],
};

// Plugin ffi (libffi): funciones de bibliotecas C. No vale en el demonio.
const FFI = {
    open: ['"libm.so.6"', 'Open a C library: {path, handle} (null opens the program itself)'],
    func: ['lib, "name", "returns", ["arg types"], {variadic}', 'C function as a callable object: f(...)'],
    call: ['f, ...args', 'Call a function made with ffi.func (same as f(...))'],
    symbol: ['lib, "name"', 'Address of a symbol (a number) or null'],
    string: ['pointer, length', 'Text at a char* address'],
    types: ['', 'C types: void bool char short int long int8…uint64 size_t float double string pointer'],
    close: ['lib', 'Close a library (its functions stop working)'],
};

// Plugin fs: archivos (rutas relativas a la carpeta del script). No vale en el demonio.
const FS = {
    read: ['"path"', 'Whole text file, or null'],
    lines: ['"path"', 'Lines of a text file (without the line break), or null'],
    json: ['"path"', 'Value of a JSON file, or null'],
    write: ['"path", value', 'Write a file (replaces it); a value that is not text is written as JSON'],
    append: ['"path", value', 'Add to the end of a file'],
    exists: ['"path"', 'true if the file or folder exists'],
    is_dir: ['"path"', 'true if the path is a folder'],
    list: ['"dir", {hidden}', 'Entries of a folder: [{name, path, dir, size}] sorted by name'],
    read_bytes: ['"path"', 'A file as a list of numbers from 0 to 255, or null'],
    write_bytes: ['"path", bytes', 'Write a list of numbers from 0 to 255 as they are; true if it could'],
    copy: ['"from", "to"', 'Copy a file byte by byte; true if it could'],
    mkdir: ['"path"', 'Create a folder and the ones it is in (like mkdir -p)'],
    remove: ['"path"', 'Delete a file or an empty folder'],
    dir: ['', 'The folder of the script (relative paths start here)'],
    cwd: ['', 'The folder the program was started from'],
};

// Plugin parallel: funciones del programa en otros núcleos.
const PARALLEL = {
    map: ['list, fn', 'Calls fn(item, index) for each item on other cores (await): the results in order'],
    run: ['fn, [args]', 'Calls fn(...args) on another core (await): its result'],
    cores: ['', 'How many threads run the work'],
};

// Plugins del proyecto KintsugiPlugins (se instalan aparte).
const HTTP = {
    get: ['url, {headers, timeout}', 'GET a url (await): {ok, status, headers, body, url, error, seconds}'],
    post: ['url, text, {headers}', 'POST a text to a url (await): the same result as http.get'],
    request: ['url, {method, body, headers, timeout, max_size, follow}', 'A request with any method (await)'],
    download: ['url, "path", {headers}', 'GET a url into a file (await)'],
    query: ['{q: "a b"}', 'An object as the query of a url: "q=a%20b"'],
};
const DBUS = {
    call: ['{bus, service, path, interface, method, args}', 'Call a method (await): {ok, value, error, error_name}'],
    get: ['{bus, service, path, interface, property}', 'Read a property, or all of them without property (await)'],
    set: ['{bus, service, path, interface, property, value}', 'Change a property (await)'],
    listen: ['{bus, service, path, interface, signal}', 'Hear signals (await): an id for dbus.next, dbus.signals and dbus.close'],
    next: ['id, timeout', 'The next signal (await): {path, interface, signal, sender, args}, or null'],
    signals: ['id', 'The signals that have already arrived, without waiting (for onframe)'],
    close: ['id', 'Stop hearing the signals of a listener'],
    notify: ['"title", "body", {icon, timeout, urgency, replaces, app}', 'Show a desktop notification (await)'],
};
const TERMINAL = {
    open: ['{command, cols, rows, cwd, history}', 'Start a program in a terminal: its id, or null'],
    screen: ['id, {scroll}', 'The screen as text with SGR colors (for <text ansi>)'],
    key: ['id, event', 'Send a key: the onkey event of Trama or a key name ("Return", "Up")'],
    write: ['id, text', 'Send text to the program as if it were typed'],
    paste: ['id, text', 'Paste text (marked as pasted if the program asked for it)'],
    resize: ['id, cols, rows', 'Change the size of the terminal'],
    info: ['id', '{alive, exit_code, title, cols, rows, cursor_row, cursor_col, history, fullscreen, changed}'],
    close: ['id', 'End the program of a terminal and free it'],
};

// Funciones sin módulo (plugin main).
const GLOBAL_FUNCTIONS = {
    wait: ['seconds', 'Waiter that finishes after the seconds: await wait(0.5)'],
    wait_for: ['waiter, timeout', 'Wait for a waiter blocking this program: its result, or null'],
    check: ['waiter', 'State of a waiter: "pending", "done" or "cancelled"'],
    result: ['waiter', 'Result of a finished waiter (null while it is pending)'],
    cancel: ['waiter', 'Cancel a pending waiter'],
    open_file: ['"path"', 'Read a file without blocking (await): its text, or null'],
    args: ['', 'Arguments given to the script: kintsugictl app.pz -- a b'],
    env: ['"NAME"', 'Value of an environment variable, or null'],
    exit: ['code', 'End the program'],
    type: ['value', '"null", "boolean", "number", "string", "array", "object", "function" or "waiter"'],
    number: ['text', 'Number from a text, or null if it is not a number'],
    to_json: ['value', 'The value as JSON text'],
    from_json: ['text', 'The value of a JSON text, or null'],
    time: ['', 'Seconds since 1970-01-01 UTC'],
    now: ['', 'Seconds of a clock for durations'],
    date: ['time, utc', 'Parts of a time: {year, month, day, hour, minute, second, weekday, yearday}'],
};

const MATH = {
    sin: ['x', 'Sine (radians)'], cos: ['x', 'Cosine (radians)'], tan: ['x', 'Tangent (radians)'],
    asin: ['x', 'Arcsine'], acos: ['x', 'Arccosine'], atan: ['x', 'Arctangent'],
    atan2: ['y, x', 'Angle of the point (x, y), in radians'],
    sqrt: ['x', 'Square root'], pow: ['base, exponent', 'Power'], exp: ['x', 'e raised to x'], log: ['x', 'Natural logarithm'],
    hypot: ['x, y', 'Length of the vector (x, y)'],
    abs: ['x', 'Absolute value'], floor: ['x', 'Round down'], ceil: ['x', 'Round up'], round: ['x', 'Nearest integer'],
    min: ['a, b, ...', 'Smallest (also of an array)'], max: ['a, b, ...', 'Largest (also of an array)'],
    clamp: ['x, lo, hi', 'x limited to [lo, hi]'], random: ['', 'Random number in [0, 1)'], pi: ['', '3.141592653589793'],
};

const WINDOW_OPTIONS = {
    title: 'Window title',
    width: 'Width in pixels (without width and height it opens maximized)',
    height: 'Height in pixels',
    theme: 'Theme of the app: a preset ("nord", "light"...) or a .conf file. The user\'s theme (kintsugictl theme) wins over it',
    frames: 'Close after N frames (tests)',
    capture: 'Save a PNG of the last frame',
    x: 'Where to open the window on the desktop (with y)',
    y: 'Where to open the window on the desktop (with x)',
    menu: 'Right-click menu: a list of {label, onselect, enabled} or "-", or a function that returns it',
    transparent: 'true: the desktop shows through where the view paints nothing',
    route: 'Where it starts ("/home"), unless it is opened at another route',
    onroute: 'Function called with trama.route() when it opens and every time the route changes',
    max_fps: 'Frames per second limit, animations included',
    onframe: 'Function called every frame with {time, dt, frame, x, y, width, height, screen_x, screen_y, screen_width, screen_height}',
    fps: 'Show the frame viewer from the start: fps, ms per frame, work and a bar per frame (F3 shows or hides it in any window)',
    driver: 'trama.screen: video driver ("auto": KMS/DRM without a desktop; "kmsdrm", "wayland", "x11"...)',
};

// Lo que se importa por su nombre (!# import "fs"): plugins que no están siempre
// (PLUGIN_MODULES de Interpreter/src/Modules.c) y la biblioteca lib/*.pz.
const KINTSUGI_IMPORTS = {
    fs: 'Plugin: files (read, write, list...)',
    ffi: 'Plugin: call functions of a .so library',
    vm: 'Plugin: VM information, modules and vm.run',
    daemon: 'Plugin: shared state of the daemon',
    trama: 'Plugin: windows and interfaces',
    parallel: 'Plugin: functions of the program on other cores',
    terminal: 'Plugin (KintsugiPlugins): programs in a terminal inside a window',
    dbus: 'Plugin (KintsugiPlugins): D-Bus calls, signals and notifications',
    http: 'Plugin (KintsugiPlugins): HTTP requests',
    test: 'Library: tests for kintsugictl test (test, equal, ok, near...)',
    neural: 'Library: small neural networks',
    time: 'Library: format(t, pattern), ago(t), pad(n, digits)...',
};

// Presets de tema (Trama/src/theme.c).
const THEME_PRESETS = ['default', 'dracula', 'nord', 'tokyo-night', 'catppuccin-mocha', 'solarized-dark',
    'light', 'catppuccin-latte', 'solarized-light'];

// Métodos de arreglos, textos y números (kit/vm/src/engine/methods.c).
const METHODS = {
    length: ['', 'array / text', 'Number of elements (or characters)', false],
    map: ['x => ...', 'array', 'New array with fn(item, index) of each element'],
    filter: ['x => ...', 'array', 'Elements for which fn(item, index) is true'],
    forEach: ['x => ...', 'array', 'Calls fn(item, index) for each element'],
    find: ['x => ...', 'array', 'First element for which fn is true (or null)'],
    findIndex: ['x => ...', 'array', 'Index of the first element for which fn is true (or -1)'],
    some: ['x => ...', 'array', 'true if fn is true for some element'],
    every: ['x => ...', 'array', 'true if fn is true for every element'],
    reduce: ['(acc, x) => ..., initial', 'array', 'Folds the array into one value'],
    push: ['value', 'array', 'Adds to the end (changes the array)'],
    pop: ['', 'array', 'Removes and returns the last element'],
    shift: ['', 'array', 'Removes and returns the first element'],
    unshift: ['value', 'array', 'Adds to the start'],
    join: ['", "', 'array', 'Joins the elements into a text'],
    concat: ['other', 'array', 'New array with both'],
    reverse: ['', 'array', 'Reverses the array (in place)'],
    sort: ['(a, b) => a - b', 'array', 'Sorts (stable; optional comparator)'],
    includes: ['value', 'array / text', 'true if it contains the value'],
    indexOf: ['value', 'array / text', 'Position of the value (or -1)'],
    flat: ['depth', 'array', 'New array without the inner arrays (1 level by default)'],
    keys: ['', 'object', 'Array with the names of its fields'],
    values: ['', 'object', 'Array with the values of its fields'],
    padStart: ['length, "0"', 'text', 'Fills the start up to that length'],
    padEnd: ['length, " "', 'text', 'Fills the end up to that length'],
    slice: ['start, end', 'array / text', 'A part (negative counts from the end)'],
    split: ['", "', 'text', 'Array of parts ("" splits into characters)'],
    trim: ['', 'text', 'Without spaces at the ends'],
    toUpperCase: ['', 'text', 'In capitals'],
    toLowerCase: ['', 'text', 'In small letters'],
    startsWith: ['"prefix"', 'text', 'true if it starts with the text'],
    endsWith: ['"suffix"', 'text', 'true if it ends with the text'],
    replace: ['"old", "new"', 'text', 'Replaces the first match'],
    replaceAll: ['"old", "new"', 'text', 'Replaces every match'],
    repeat: ['n', 'text', 'The text n times'],
    toFixed: ['digits', 'number', 'Text with that many decimals'],
};

const EVENTS = ['onClick', 'onhover', 'onwheel', 'onmousedown', 'onmouseup', 'onkeydown', 'onkeyup', 'onkey'];
const PADDING = ['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left'];
// Lo que tiene toda caja (MARKUP_BOX_ATTRIBUTES en Trama/src/markup.c).
const BOX = ['background', ...PADDING, 'radius', 'border', 'border-width', 'shadow', 'shadow-color'];
const SIZE = ['width', 'height'];
const CONTAINER = ['gap', ...SIZE, 'direction', 'align', 'valign', 'justify', 'clip', 'modal', 'onClose'];
const FIELD = [...BOX, 'color', 'size', ...SIZE, 'bind', 'placeholder', 'placeholder-color', 'font', 'bold', 'disabled', 'onChange'];

// Atributos que acepta cada etiqueta (Trama/src/markup.c).
const TAGS = {
    ui: ['Root of a .trama document', ['background', ...PADDING, 'gap', ...SIZE, 'direction', 'align', 'valign', 'justify', 'onresize']],
    column: ['Vertical container', [...BOX, ...CONTAINER]],
    row: ['Horizontal container', [...BOX, ...CONTAINER]],
    grid: ['Grid of N columns', [...BOX, 'gap', ...SIZE, 'columns', 'clip', 'modal', 'onClose']],
    scroll: ['Scrolling container', [...BOX, ...CONTAINER]],
    text: ['Text (also a box: background, padding, border, shadow)', [...BOX, ...SIZE, 'align', 'valign', 'color', 'size', 'underline', 'selectable', 'bind', 'ansi', 'font', 'bold']],
    button: ['Button', [...BOX, 'color', 'size', ...SIZE, 'gap', 'align', 'valign', 'clip', 'font', 'bold', 'disabled']],
    input: ['Field: text, number, date, checkbox, range... (type)', [...FIELD, 'type', 'min', 'max', 'step', 'onSubmit']],
    textarea: ['Multi-line text field (code, notes): Enter, Tab, arrows by line', [...FIELD, 'colors']],
    image: ['Image: PNG, JPEG, WebP or SVG', ['src', ...SIZE, 'fit', 'border', 'border-width']],
    video: ['Video with sound: MP4, WebM, MKV, MOV or OGV', ['src', ...SIZE, 'fit', 'autoplay', 'loop', 'muted', 'controls', 'border', 'border-width']],
    rect: ['Colored rectangle', ['color', ...SIZE, 'radius', 'border', 'border-width', 'shadow', 'shadow-color']],
    canvas: ['Points drawn by the script: points={[x, y, radius, 0xRRGGBB color, opacity, ...]}', ['points', 'background', ...SIZE, 'radius', 'border', 'border-width']],
    spacer: ['Empty space', [...SIZE]],
    separator: ['Divider line', ['color', 'thickness', 'orientation', ...SIZE]],
    component: ['Defines your own element: <component name="Card" title="default">, one root element; {prop} and <slot/> inside', ['name']],
    slot: ['Inside a <component>: where the children of the element go', []],
    outlet: ['Embedded subpage', [...BOX, 'src', ...CONTAINER]],
    context: ['Document variables (.trama only)', []],
};

// Opacidad, transiciones, transformaciones y animate: todas las etiquetas que se dibujan (no spacer ni context).
const MOTION = ['opacity', 'transition', 'duration', 'delay', 'ease', 'translate-x', 'translate-y', 'scale', 'rotate', 'animate',
    'layout', 'enter', 'exit', 'cursor'];
const LIMITS = ['min-width', 'max-width', 'min-height', 'max-height'];
// Encima de lo demás, arrastrar, cambiar el tamaño, y arrastrar y soltar.
const LAYER = ['position', 'top', 'right', 'bottom', 'left', 'z', 'anchor', 'drag', 'drag-handle', 'resize',
    'draggable', 'drag-data', 'drag-type', 'drop-accept', 'drop-zone'];
const DRAG_EVENTS = ['ondragstart', 'ondragend', 'ondragenter', 'ondragleave', 'ondrop'];
const DRAWN = tag => !['component', 'slot', 'context'].includes(tag);
const ANIMATIONS = ['spin', 'ping', 'pulse', 'bounce', 'wiggle', 'float', 'fade-in', 'slide-up', 'slide-down',
    'slide-left', 'slide-right', 'zoom-in', 'shake', 'none'];
for (const [tag, [, attributes]] of Object.entries(TAGS)) {
    if (tag !== 'spacer' && tag !== 'context') attributes.push(...MOTION);
    if (DRAWN(tag) && !['rect', 'image', 'video'].includes(tag)) attributes.push(...LIMITS);
    if (DRAWN(tag) && !['spacer', 'ui'].includes(tag)) attributes.push(...LAYER, ...DRAG_EVENTS);
    if (tag !== 'context') attributes.push('menu');   // menú del clic derecho (markup.c: base_attributes)
}
// Los estados solo cambian estos (Trama/src/markup.c). focus: vale en los
// campos y en lo que se pulsa; disabled:, donde haya disabled.
const STATES = ['hover', 'active', 'focus', 'disabled', 'dragging', 'drop'];
// Las que no cambian con sm:, md:... (NOT_RESPONSIVE en Trama/src/markup.c).
const NOT_RESPONSIVE = ['ansi', 'disabled', 'modal', 'type'];
const STATE_PROPERTIES = ['background', 'color', 'border', 'border-width', 'opacity', 'shadow', 'shadow-color',
    'translate-x', 'translate-y', 'scale', 'rotate', 'ring', 'ring-width'];
const SHADOWS = ['sm', 'md', 'lg', 'xl', '2xl', 'none'];

// Utilidades al estilo de Tailwind, sin valor: <row p-4 bg-primary rounded-lg>
// (Trama/src/markup_utilities.c). Escala: 1 = 4 px; [N] = N px exactos.
const THEME_COLORS = ['canvas', 'text', 'muted', 'surface', 'primary', 'secondary', 'accent',
    'success', 'warning', 'danger', 'border', 'white', 'black', 'transparent'];
const SPACING = ['0', 'px', '0.5', '1', '1.5', '2', '2.5', '3', '4', '5', '6', '8', '10', '12', '16', '20', '24'];
const TEXT_SIZES = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, '2xl': 24, '3xl': 30, '4xl': 36,
    '5xl': 48, '6xl': 60, '7xl': 72, '8xl': 96, '9xl': 128 };
const RADII = { '': 4, none: 0, sm: 2, md: 6, lg: 8, xl: 12, '2xl': 16, '3xl': 24, full: 9999 };
const WIDTHS = { none: 0, xs: 320, sm: 384, md: 448, lg: 512, xl: 576, '2xl': 672, '3xl': 768, '4xl': 896,
    '5xl': 1024, '6xl': 1152, '7xl': 1280 };
const PRESENCES = ['fade', 'zoom', 'pop', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'none'];
const ANCHORS = ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
const CURSORS = ['default', 'pointer', 'text', 'move', 'wait', 'not-allowed'];
const EASES = ['linear', 'in', 'out', 'in-out', 'emphasized', 'spring', 'snappy', 'bouncy'];
const INPUT_TYPES = ['text', 'password', 'email', 'url', 'tel', 'number', 'integer', 'date', 'time', 'color', 'checkbox', 'range'];
const BREAKPOINTS = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 };

function px(step) {
    if (step === 'px') return '1';
    const bracket = /^\[(\d+(?:\.\d+)?)(?:px)?\]$/.exec(step);
    if (bracket) return bracket[1];
    return /^\d+(\.\d+)?$/.test(step) ? String(parseFloat(step) * 4) : null;
}

// Las utilidades de tope, texto, foco, movimiento del layout, capas y arrastrar.
function layerUtility(name, tag) {
    const side = v => px(v) ?? null;
    const color = c => { const v = c.replace(/^\[(.*)\]$/, '$1'); return THEME_COLORS.includes(v.split('/')[0]) || /^#[0-9a-fA-F]{6}/.test(v) ? v : null; };
    let x;
    if ((x = /^(min|max)-([wh])-(.+)$/.exec(name))) {
        const value = x[3] in WIDTHS ? String(WIDTHS[x[3]]) : px(x[3]);
        return value === null ? null : { [`${x[1]}-${x[2] === 'w' ? 'width' : 'height'}`]: value };
    }
    if ((x = /^text-(left|center|right)$/.exec(name))) return tag === 'text' || tag === 'button' ? { align: x[1] } : null;
    if (name === 'justify-between') return { justify: 'between' };
    if (name === 'ring') return { 'ring-width': '2' };
    if ((x = /^ring-(?:(\d+)|\[(\d+)(?:px)?\])$/.exec(name))) return { 'ring-width': x[1] || x[2] };
    if ((x = /^ring-(.+)$/.exec(name))) return color(x[1]) ? { ring: color(x[1]) } : null;
    if ((x = /^layout(?:-(position|size))?$/.exec(name))) return { layout: x[1] || 'all' };
    if ((x = /^(enter|exit)-(.+)$/.exec(name))) {
        return PRESENCES.includes(x[2]) || (x[1] === 'enter' && /^expand(-x)?$/.test(x[2])) ? { [x[1]]: x[2] } : null;
    }
    if (/^(absolute|fixed|static)$/.test(name)) return { position: name };
    if ((x = /^anchor-(.+)$/.exec(name))) return ANCHORS.includes(x[1]) ? { anchor: x[1] } : null;
    if ((x = /^z-(\d+)$/.exec(name))) return +x[1] <= 1000 ? { z: x[1] } : null;
    if ((x = /^(-?)(inset|top|right|bottom|left)-(.+)$/.exec(name)) && side(x[3]) !== null) {
        const value = x[1] && side(x[3]) !== '0' ? `-${side(x[3])}` : side(x[3]);
        return Object.fromEntries((x[2] === 'inset' ? ['top', 'right', 'bottom', 'left'] : [x[2]]).map(s => [s, value]));
    }
    if (/^(drag|drag-handle|resize|draggable|drop-zone)$/.test(name)) return { [name]: 'true' };
    if ((x = /^(drag|resize)-([xy])$/.exec(name))) return { [x[1]]: x[2] };
    if (name === 'resize-none') return { resize: 'false' };
    if (name === 'clip' || name === 'overflow-hidden') return { clip: 'true' };
    if (name === 'ansi') return tag === 'text' ? { ansi: 'true' } : null;
    if ((x = /^font-(mono|sans)$/.exec(name))) return { font: x[1] };
    if ((x = /^font-(bold|semibold|normal)$/.exec(name))) return { bold: String(x[1] !== 'normal') };
    if ((x = /^cursor-(.+)$/.exec(name))) return CURSORS.includes(x[1]) ? { cursor: x[1] } : null;
    return null;
}

// Qué atributos da una utilidad en una etiqueta (como markup_utilities.c), o null.
// items-* es el eje cruzado y justify-* el principal; aquí se supone la
// dirección de la etiqueta (<row> y <button> en fila, el resto en columna).
function expandUtility(token, tag) {
    const m = /^(?:(sm|md|lg|xl|2xl|hover|active|focus|disabled|dragging|drop):)?(.+)$/.exec(token);
    const prefix = m[1] ? m[1] + ':' : '';
    const name = m[2];
    const color = c => {
        const [base, alpha] = c.replace(/^\[(.*)\]$/, '$1').split('/');
        if (alpha !== undefined && !/^\d+$/.test(alpha)) return null;
        return THEME_COLORS.includes(base) || /^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(base)
            ? c.replace(/^\[(.*)\]$/, '$1') : null;
    };
    const sizing = v => v === 'full' || v === 'screen' ? 'fill' : v === 'auto' || v === 'fit' ? 'auto' : px(v);
    let r = null, x;
    if ((x = /^p-(.+)$/.exec(name)) && px(x[1])) r = { padding: px(x[1]) };
    else if ((x = /^px-(.+)$/.exec(name)) && px(x[1])) r = { 'padding-left': px(x[1]), 'padding-right': px(x[1]) };
    else if ((x = /^py-(.+)$/.exec(name)) && px(x[1])) r = { 'padding-top': px(x[1]), 'padding-bottom': px(x[1]) };
    else if ((x = /^p([trbl])-(.+)$/.exec(name)) && px(x[2])) {
        r = { [`padding-${{ t: 'top', r: 'right', b: 'bottom', l: 'left' }[x[1]]}`]: px(x[2]) };
    }
    else if ((x = /^gap-(.+)$/.exec(name)) && px(x[1])) r = { gap: px(x[1]) };
    else if ((x = /^w-(.+)$/.exec(name)) && sizing(x[1])) r = { width: sizing(x[1]) };
    else if ((x = /^h-(.+)$/.exec(name)) && sizing(x[1])) r = { height: sizing(x[1]) };
    else if ((x = /^size-(.+)$/.exec(name)) && sizing(x[1])) r = { width: sizing(x[1]), height: sizing(x[1]) };
    else if ((x = /^bg-(.+)$/.exec(name)) && color(x[1])) r = { [tag === 'rect' || tag === 'separator' ? 'color' : 'background']: color(x[1]) };
    else if ((x = /^text-(.+)$/.exec(name)) && x[1] in TEXT_SIZES) r = { size: String(TEXT_SIZES[x[1]]) };
    else if ((x = /^text-\[(\d+)\]$/.exec(name))) r = { size: x[1] };
    else if ((x = /^text-(.+)$/.exec(name)) && color(x[1])) r = { color: color(x[1]) };
    else if (name === 'border') r = { border: 'border' };
    else if ((x = /^border-(?:(\d+)|\[(\d+)(?:px)?\]|(none))$/.exec(name))) {
        r = { [tag === 'separator' ? 'thickness' : 'border-width']: x[3] ? '0' : x[1] || x[2] };
    }
    else if ((x = /^border-(.+)$/.exec(name)) && color(x[1])) r = { border: color(x[1]) };
    else if (name === 'shadow') r = { shadow: 'base' };
    else if ((x = /^shadow-(.+)$/.exec(name)) && SHADOWS.includes(x[1])) r = { shadow: x[1] };
    else if ((x = /^shadow-(.+)$/.exec(name)) && color(x[1])) r = { 'shadow-color': color(x[1]) };
    else if ((x = /^placeholder-(.+)$/.exec(name)) && color(x[1])) r = { 'placeholder-color': color(x[1]) };
    else if ((x = /^rounded(?:-(.*))?$/.exec(name)) && (x[1] || '') in RADII) r = { radius: String(RADII[x[1] || '']) };
    else if ((x = /^rounded-\[(\d+)\]$/.exec(name))) r = { radius: x[1] };
    else if (name === 'flex-row') r = { direction: 'row' };
    else if (name === 'flex-col') r = { direction: 'column' };
    else if ((x = /^(items|justify)-(start|center|end)$/.exec(name))) {
        const row = tag === 'row' || tag === 'button';
        const horizontal = x[1] === 'items' ? !row : row;
        const value = x[2] === 'center' ? 'center' : x[2] === 'start' ? (horizontal ? 'left' : 'top') : (horizontal ? 'right' : 'bottom');
        r = { [horizontal ? 'align' : 'valign']: value };
    }
    else if (name === 'center') r = { align: 'center', valign: 'center' };
    else if ((x = /^grid-cols-(\d+)$/.exec(name))) r = { columns: x[1] };
    else if ((x = /^object-(contain|cover|fill)$/.exec(name))) r = { fit: x[1] };
    else if (name === 'underline') r = { underline: 'true' };
    else if (name === 'select-text') r = { selectable: 'true' };
    else if (name === 'vertical') r = { orientation: 'vertical' };
    else if ((x = /^opacity-(\d+)$/.exec(name)) && +x[1] <= 100) r = { opacity: String(+x[1] / 100) };
    else if ((x = /^opacity-\[(\d*\.?\d+)\]$/.exec(name)) && +x[1] <= 1) r = { opacity: x[1] };
    else if (name === 'transition') r = { transition: 'all' };
    else if ((x = /^transition-(all|colors|opacity|transform|none)$/.exec(name))) r = { transition: x[1] };
    else if ((x = /^(-?)translate-([xy])-(?:(\d*\.?\d+)|px|\[(\d*\.?\d+)(?:px)?\])$/.exec(name))) {
        const px = x[4] !== undefined ? +x[4] : x[3] !== undefined ? +x[3] * 4 : 1;
        r = { [`translate-${x[2]}`]: String(x[1] && px ? -px : px) };
    }
    else if ((x = /^(-?)rotate-(?:(\d+)|\[(\d*\.?\d+)(?:deg)?\])$/.exec(name))) {
        const deg = +(x[2] ?? x[3]);
        r = { rotate: String(x[1] && deg ? -deg : deg) };
    }
    else if ((x = /^scale-(\d+)$/.exec(name)) && +x[1] <= 6400) r = { scale: String(+x[1] / 100) };
    else if ((x = /^scale-\[(\d*\.?\d+)\]$/.exec(name)) && +x[1] <= 64) r = { scale: x[1] };
    else if ((x = /^animate-([a-z-]+)$/.exec(name)) && ANIMATIONS.includes(x[1])) r = { animate: x[1] };
    else if ((x = /^(duration|delay)-(?:(\d+)|\[(\d+)(?:ms)?\])$/.exec(name)) && +(x[2] || x[3]) <= 60000) r = { [x[1]]: x[2] || x[3] };
    else if ((x = /^ease-(.+)$/.exec(name)) && EASES.includes(x[1])) r = { ease: x[1] };
    else r = layerUtility(name, tag);
    if (!r) return null;
    // Solo lo que la etiqueta admite (de un componente no se sabe: todo).
    if (TAGS[tag] && !Object.keys(r).every(k => TAGS[tag][1].includes(k) || k.startsWith('ring'))) return null;
    if (m[1] in BREAKPOINTS && Object.keys(r).some(k => NOT_RESPONSIVE.includes(k))) return null;
    if (m[1] && (name === 'border' || name === 'shadow')) return null;   // con prefijo piden un valor
    const state = STATES.includes(m[1]);
    if (state && !Object.keys(r).every(k => STATE_PROPERTIES.includes(k))) return null;
    if (m[1] !== 'focus' && ('ring' in r || 'ring-width' in r)) return null;
    if (m[1] === 'focus' && ['ui', 'context', 'spacer', 'separator'].includes(tag)) return null;
    if (m[1] === 'disabled' && !['button', 'input', 'textarea'].includes(tag)) return null;
    return Object.entries(r).map(([k, v]) => `${prefix}${k}="${v}"`).join(' ');
}

const UTILITIES = [
    ...SPACING.map(n => `p-${n}`), ...SPACING.map(n => `gap-${n}`),
    ...['px', 'py', 'pt', 'pr', 'pb', 'pl'].flatMap(p => SPACING.map(n => `${p}-${n}`)),
    ...['0', '2', '4', '8', 'none'].map(n => `border-${n}`),
    'shadow', ...SHADOWS.map(n => `shadow-${n}`), ...THEME_COLORS.map(c => `shadow-${c}`),
    ...THEME_COLORS.map(c => `placeholder-${c}`),
    ...['full', 'auto', ...SPACING.slice(2)].map(n => `w-${n}`),
    ...['full', 'auto', ...SPACING.slice(2)].map(n => `h-${n}`),
    ...SPACING.slice(2).map(n => `size-${n}`),
    ...THEME_COLORS.map(c => `bg-${c}`), ...THEME_COLORS.map(c => `text-${c}`),
    ...THEME_COLORS.map(c => `border-${c}`), 'border',
    ...Object.keys(TEXT_SIZES).map(n => `text-${n}`),
    ...Object.keys(RADII).map(n => n ? `rounded-${n}` : 'rounded'),
    'flex-row', 'flex-col', 'center',
    ...['start', 'center', 'end'].flatMap(v => [`items-${v}`, `justify-${v}`]),
    ...[2, 3, 4].map(n => `grid-cols-${n}`), ...['contain', 'cover', 'fill'].map(v => `object-${v}`),
    'underline', 'select-text', 'vertical',
    ...[0, 25, 50, 75, 100].map(n => `opacity-${n}`),
    'transition', ...['colors', 'opacity', 'transform', 'none'].map(v => `transition-${v}`),
    ...[1, 2, 4, 8].flatMap(n => [`translate-x-${n}`, `-translate-x-${n}`, `translate-y-${n}`, `-translate-y-${n}`]),
    ...[50, 75, 90, 95, 100, 105, 110, 125, 150].map(n => `scale-${n}`),
    ...[1, 2, 3, 6, 12, 45, 90, 180].flatMap(n => [`rotate-${n}`, `-rotate-${n}`]),
    ...ANIMATIONS.map(a => `animate-${a}`),
    ...[75, 150, 300, 500, 1000].map(n => `duration-${n}`), ...[75, 150, 300].map(n => `delay-${n}`),
    ...EASES.map(v => `ease-${v}`),
    ...['min-w', 'max-w', 'max-h'].flatMap(p => Object.keys(WIDTHS).map(n => `${p}-${n}`)),
    'text-left', 'text-center', 'text-right', 'justify-between', 'font-mono', 'font-bold', 'font-normal', 'ansi',
    'ring', 'ring-0', 'ring-4', ...THEME_COLORS.map(c => `ring-${c}`),
    'layout', 'layout-position', 'layout-size',
    ...[...PRESENCES, 'expand', 'expand-x'].map(n => `enter-${n}`), ...PRESENCES.map(n => `exit-${n}`),
    'absolute', 'fixed', 'static', ...ANCHORS.map(a => `anchor-${a}`), ...[0, 10, 20, 50].map(n => `z-${n}`),
    ...['inset', 'top', 'right', 'bottom', 'left'].flatMap(s => ['0', '2', '4', '8'].map(n => `${s}-${n}`)),
    'drag', 'drag-x', 'drag-y', 'drag-handle', 'resize', 'resize-x', 'resize-y', 'draggable', 'drop-zone', 'clip',
    ...CURSORS.map(c => `cursor-${c}`),
];

const ATTRIBUTE_VALUES = {
    width: ['fill', 'auto'], height: ['fill', 'auto'],
    direction: ['row', 'column'],
    align: ['left', 'center', 'right'], valign: ['top', 'center', 'bottom'],
    fit: ['contain', 'cover', 'fill'],
    orientation: ['horizontal', 'vertical'],
    underline: ['true', 'false'], selectable: ['true', 'false'],
    background: THEME_COLORS, color: THEME_COLORS, border: THEME_COLORS,
    'shadow-color': THEME_COLORS, 'placeholder-color': THEME_COLORS,
    shadow: ['none', 'sm', 'base', 'md', 'lg', 'xl', '2xl'],
    transition: ['all', 'colors', 'opacity', 'transform', 'none'], ease: EASES,
    type: INPUT_TYPES, justify: ['between'], font: ['mono', 'sans'], cursor: CURSORS,
    layout: ['all', 'position', 'size'], enter: [...PRESENCES, 'expand', 'expand-x'], exit: PRESENCES,
    position: ['absolute', 'fixed', 'static'], anchor: ANCHORS, drag: ['true', 'x', 'y'], resize: ['true', 'x', 'y'],
    ...Object.fromEntries(['bold', 'disabled', 'modal', 'clip', 'ansi', 'draggable', 'drop-zone', 'drag-handle'].map(n => [n, ['true', 'false']])),
    animate: ANIMATIONS,
};

const ACTIONS = {
    set: 'set variable = expression',
    toggle: 'toggle variable (flips a boolean)',
    inc: 'inc variable (adds 1)',
    dec: 'dec variable (subtracts 1)',
    emit: 'emit text_or_variable',
    render: 'render path.trama (replaces the page)',
    navigate: 'navigate outlet path.trama (changes a subpage)',
};

const KIND = vscode.CompletionItemKind;

// --- Utilidades --------------------------------------------------------------

function item(label, kind, detail, doc, insert) {
    const it = new vscode.CompletionItem(label, kind);
    if (detail) it.detail = detail;
    if (doc) it.documentation = new vscode.MarkdownString(doc);
    if (insert) it.insertText = insert;
    return it;
}

function functionItems(table, owner) {
    return Object.entries(table).map(([name, [args, doc]]) => {
        const it = item(name, KIND.Function, `${owner}.${name}(${args})`, doc,
            new vscode.SnippetString(`${name}($0)`));
        it.command = { command: 'editor.action.triggerParameterHints', title: '' };
        return it;
    });
}

function tagItems(withContext) {
    return Object.entries(TAGS)
        .filter(([name]) => withContext || name !== 'context')
        .map(([name, [doc]]) => item(name, KIND.Class, `<${name}>`, doc));
}

// Etiqueta abierta (sin cerrar con >) en la que está el cursor, o null.
function openTag(textBefore) {
    const lt = textBefore.lastIndexOf('<');
    if (lt < 0 || textBefore.indexOf('>', lt) >= 0) return null;
    const m = /^<([A-Za-z$][\w.$]*)\s/.exec(textBefore.slice(lt));
    return m ? m[1] : null;
}

// Rango de la palabra que se está escribiendo (bg-pri, md:p-…).
function utilityRange(document, position) {
    const line = document.lineAt(position).text.slice(0, position.character);
    const m = /[\w:.\-\[\]#/]*$/.exec(line);
    return new vscode.Range(position.translate(0, -m[0].length), position);
}

function attributeItems(tag, range) {
    const known = TAGS[tag];
    const names = known ? [...known[1], 'id', ...EVENTS] : ['id'];
    const attributes = [...new Set(names)].map(name => {
        const it = item(name, EVENTS.includes(name) ? KIND.Event : KIND.Property, `attribute of <${tag}>`);
        it.insertText = new vscode.SnippetString(`${name}="$1"`);
        return it;
    });
    if (tag === 'context') return attributes;
    // Con un prefijo escrito (md:, hover:), las utilidades llevan el prefijo
    // (expandUtility descarta las que no valen con hover:/active:).
    const utilities = [];
    for (const prefix of ['', ...[...Object.keys(BREAKPOINTS), ...STATES].map(b => b + ':')]) {
        for (const name of UTILITIES) {
            const expanded = expandUtility(prefix + name, tag);
            if (!expanded) continue;
            const it = item(prefix + name, KIND.Constant, expanded);
            it.sortText = (prefix ? '2' : '1') + name;
            if (range) it.range = range;
            utilities.push(it);
        }
    }
    return [...attributes, ...utilities];
}

function valueItems(attribute) {
    return (ATTRIBUTE_VALUES[attribute] || []).map(v => item(v, KIND.Value));
}

// --- Proveedores -------------------------------------------------------------

function textBeforeCursor(document, position) {
    // Unas líneas hacia atrás: una etiqueta puede ocupar varias líneas.
    const start = new vscode.Position(Math.max(0, position.line - 15), 0);
    return document.getText(new vscode.Range(start, position));
}

const kintsugiProvider = {
    provideCompletionItems(document, position) {
        const before = textBeforeCursor(document, position);
        const line = document.lineAt(position).text.slice(0, position.character);

        if (/\bconsole\.\w*$/.test(line)) return functionItems(CONSOLE, 'console');
        if (/\btrama\.\w*$/.test(line)) return functionItems(TRAMA, 'trama');
        if (/\bvm\.\w*$/.test(line)) return functionItems(VM, 'vm');
        if (/\bffi\.\w*$/.test(line)) return functionItems(FFI, 'ffi');
        if (/\bfs\.\w*$/.test(line)) return functionItems(FS, 'fs');
        if (/\bmath\.\w*$/.test(line)) return functionItems(MATH, 'math');
        if (/\bparallel\.\w*$/.test(line)) return functionItems(PARALLEL, 'parallel');
        if (/\bhttp\.\w*$/.test(line)) return functionItems(HTTP, 'http');
        if (/\bdbus\.\w*$/.test(line)) return functionItems(DBUS, 'dbus');
        if (/\bterminal\.\w*$/.test(line)) return functionItems(TERMINAL, 'terminal');
        if (/\b(?:daemon|demonio)\.\w*$/.test(line)) return functionItems(DAEMON, 'daemon');
        if (/^\s*!#\s*(?:permission|permiso)\s+[\w.]*$/.test(line)) {
            return PERMISSIONS.map(p => item(p, KIND.EnumMember, 'daemon permission'));
        }
        if (/^\s*!#\s*import\s+["'][\w/]*$/.test(line)) {
            return Object.entries(KINTSUGI_IMPORTS).map(([name, doc]) => item(name, KIND.Module, 'Kintsugi module', doc));
        }
        if (/^\s*!#\s*\w*$/.test(line)) {
            return ['include', 'import', 'connect', 'charget', 'define', 'permission', 'module', 'export', 'app',
                'name', 'icon', 'files', 'dev'].map(d => item(d, KIND.Keyword, `!# ${d}`));
        }
        if (/trama\.(?:window|screen)\([^)]*\{[^}]*$/.test(before)) {
            return Object.entries(WINDOW_OPTIONS).map(([name, doc]) => {
                const it = item(name, KIND.Property, 'trama.window / trama.screen option', doc);
                it.insertText = new vscode.SnippetString(`${name}: $0`);
                return it;
            });
        }

        // Marcado de Trama dentro del script
        const value = /([\w-]+)="[^"]*$/.exec(line);
        const tag = openTag(before);
        if (tag && value) return valueItems(value[1]);
        if (tag) return attributeItems(tag, utilityRange(document, position));
        if (/(?:^|[=(,\s>]|return)\s*<\w*$/.test(line)) return tagItems(false);

        // theme: "..." en trama.window → presets
        if (/\btheme:\s*"[\w-]*$/.test(line)) {
            return THEME_PRESETS.map(p => item(p, KIND.EnumMember, 'theme preset'));
        }
        // Una palabra suelta: las funciones que no son de un módulo.
        if (/(?:^|[^\w.$"'`<\/])[a-z]\w*$/.test(line)) {
            return Object.entries(GLOBAL_FUNCTIONS).map(([name, [args, doc]]) =>
                item(name, KIND.Function, `${name}(${args})`, doc, new vscode.SnippetString(`${name}($0)`)));
        }
        // x.  → métodos de arreglos, textos y números
        if (/[\w\)\]"']\.\w*$/.test(line)) {
            return Object.entries(METHODS).map(([name, [args, kind, doc, call]]) => {
                const it = item(name, call === false ? KIND.Property : KIND.Method, `${kind}: .${name}${call === false ? '' : `(${args})`}`, doc);
                if (call !== false) it.insertText = new vscode.SnippetString(`${name}($0)`);
                it.sortText = 'z' + name;   // después de los campos que VS Code conozca
                return it;
            });
        }
        return undefined;   // el resto: palabras del archivo y snippets
    },
};

const tramaProvider = {
    provideCompletionItems(document, position) {
        const before = textBeforeCursor(document, position);
        const line = document.lineAt(position).text.slice(0, position.character);

        const event = /\bon[a-z]+="([^"]*)$/.exec(line);
        if (event) {
            return Object.entries(ACTIONS).map(([name, doc]) => item(name, KIND.Keyword, doc));
        }
        const value = /(?:[a-z]+:)?([\w-]+)="[^"]*$/.exec(line);
        const tag = openTag(before);
        if (tag && value) return valueItems(value[1]);
        if (tag) return attributeItems(tag, utilityRange(document, position));
        if (/<\w*$/.test(line)) return tagItems(true);
        return undefined;
    },
};

// Al pasar el ratón por una utilidad: el atributo que da (p-4 → padding="16").
const utilityHover = {
    provideHover(document, position) {
        const range = document.getWordRangeAtPosition(position, /[\w:.\-\[\]#/]+/);
        if (!range) return undefined;
        const before = textBeforeCursor(document, range.start);
        const tag = openTag(before);
        if (!tag) return undefined;
        const expanded = expandUtility(document.getText(range), tag);
        if (!expanded) return undefined;
        return new vscode.Hover(new vscode.MarkdownString().appendCodeblock(expanded, 'html'), range);
    },
};

function activate(context) {
    activateDaemon(context);   // barra de estado, panel y hover de módulos (daemon.js)
    context.subscriptions.push(
        vscode.languages.registerCompletionItemProvider('kintsugi', kintsugiProvider, '.', '<', ' ', '"', '{', '-', ':'),
        vscode.languages.registerCompletionItemProvider('trama', tramaProvider, '<', ' ', '"', '-', ':'),
        vscode.languages.registerHoverProvider('kintsugi', utilityHover),
        vscode.languages.registerHoverProvider('trama', utilityHover),
    );
}

function deactivate() {}

module.exports = { activate, deactivate };
