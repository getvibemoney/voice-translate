/* Audit plugin: reads a region of a protected document through every local attack vector
   and reports which ones leak the text. Reading stays local, translation stays in the app. */
registerPlugin(adapterPlugin('audit'));
