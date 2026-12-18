import {createElement} from "react";
import {hydrateRoot} from "react-dom/client";
import DemoPage from "./DemoPage.jsx";
const data=JSON.parse(document.getElementById("demo-data").textContent);
hydrateRoot(document.getElementById("root"),createElement(DemoPage,{data}));

