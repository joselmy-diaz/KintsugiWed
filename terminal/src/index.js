// Plugin terminal para la VM web: en una página no hay terminal. Están las funciones del
// de C (KintsugiPlugins/terminal) para que un programa que también la usa (un editor)
// corra en el navegador: open da null y dice por qué, y las demás, que no hay ninguna.

export default {
    name: "terminal",
    functions: (vm) => {
        const no = () => false, none = () => null;
        return {
            open: () => { vm.log("ERROR", "terminal.open: there is no terminal in a page"); return null; },
            key: no, mouse: no, write: no, paste: no, resize: no, close: no, move: no,
            screen: none, info: none, adopt: none,
        };
    },
};
