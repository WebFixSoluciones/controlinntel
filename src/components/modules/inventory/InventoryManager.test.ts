import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
const sourceRoot = fileURLToPath(new URL("../../../", import.meta.url));
const compiled = new Map<string, string>();

function renderInventory(snapshot: Record<string, unknown>, tab = "servicios", search = "") {
  const state = {
    currentUser: { uid: "qa", role: "superadmin", status: "activo" },
    inventoryProducts: [],
    inventoryWarehouses: [],
    inventoryCategories: [],
    inventoryBrands: [],
    inventoryKardex: [],
    inventoryTransfers: [],
    inventoryAdjustments: [],
    ...snapshot,
  };
  const dependencies = new Map<string, unknown>([
    ["next/navigation", { useSearchParams: () => new URLSearchParams({ sub: tab }), useRouter: () => ({}) }],
    ["@/lib/state", { useApp: () => state }],
    ["@/lib/toast-context", { useToast: () => ({}) }],
    ["react", { ...React, useState: <T,>(initial: T) => React.useState(initial === "" ? search as T : initial) }],
  ]);
  const loaded = new Map<string, { exports: any }>();

  function load(base: string) {
    const file = [base, base + ".ts", base + ".tsx"].find(candidate => statSync(candidate, { throwIfNoEntry: false })?.isFile());
    assert.ok(file, base);
    const cached = loaded.get(file);
    if (cached) return cached.exports;
    const testModule = { exports: {} };
    loaded.set(file, testModule);
    if (!compiled.has(file)) {
      const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
        compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
      });
      compiled.set(file, outputText);
    }
    const requireFrom = (id: string): unknown => {
      if (dependencies.has(id)) return dependencies.get(id);
      if (id.startsWith("@/")) return load(path.join(sourceRoot, id.slice(2)));
      if (id.startsWith(".")) return load(path.resolve(path.dirname(file), id));
      return require(id);
    };
    const evaluate = vm.compileFunction(compiled.get(file)!, ["require", "module", "exports"], { filename: file });
    evaluate(requireFrom, testModule, testModule.exports);
    return testModule.exports;
  }

  const { InventoryManager } = load(fileURLToPath(new URL("./InventoryManager.tsx", import.meta.url)));
  return renderToStaticMarkup(React.createElement(InventoryManager));
}

const service = { id: "srv", sku: "SRV", name: "Instalación de fibra", type: "servicio", status: "activo", unit: "servicio" };

test("the services inventory renders monetary values persisted as numbers or numeric text", () => {
  const html = renderInventory({
    inventoryProducts: [{ ...service, baseCost: 4, salePrice: "18.50", salePriceConIva: "21.28" }],
  });
  assert.match(html, /\$4\.00/);
  assert.match(html, /\$18\.50/);
  assert.match(html, /\$21\.28/);
});

test("the products inventory renders costs and prices persisted as numeric text", () => {
  const html = renderInventory({
    inventoryProducts: [{ ...service, id: "product", sku: "ONT", name: "Equipo ONT", type: "producto", baseCost: "4.50", salePrice: "18.50", salePriceConIva: "21.28", stock: 1, minStock: 0 }],
  }, "productos");
  assert.match(html, /Equipo ONT/);
  assert.match(html, /\$4\.50/);
  assert.match(html, /\$18\.50/);
  assert.match(html, /\$21\.28/);
});

test("the services inventory opens with an older Kardex row missing the product name", () => {
  const snapshot = {
    inventoryProducts: [service],
    inventoryKardex: [{ id: "movement", type: "SALE", date: "2026-11-01", concept: "Venta 001-001-001" }],
  };
  assert.match(renderInventory(snapshot), /Instalación de fibra/);
  assert.match(renderInventory(snapshot, "productos"), /Buscar producto/);
  assert.match(renderInventory(snapshot), /Instalación de fibra/);
});

test("the services inventory search tolerates movement records saved without display labels", () => {
  const html = renderInventory({
    inventoryProducts: [service, { ...service, id: "another", name: "Soporte técnico" }],
    inventoryTransfers: [{ transferNumber: "TRF-QA", productName: "Router", reason: "Traspaso" }],
    inventoryAdjustments: [{
      adjustmentNumber: "ADJ-QA", concept: "Ajuste de stock", responsibleUser: "qa",
      items: [{ productId: "router", type: "ingreso", quantity: 1, unitCost: 15 }],
    }],
  }, "servicios", "fibra");
  assert.match(html, /Instalación de fibra/);
  assert.doesNotMatch(html, /Soporte técnico/);
});

test("an inventory user without tariff visibility never receives service amount cells", () => {
  const html = renderInventory({
    currentUser: {
      uid: "qa",
      role: "consulta",
      status: "activo",
      permissionModelVersion: 2,
      modulePermissions: { inventarios: { enabled: true, submodules: { servicios: true } }, visibility: { canViewServicePrices: false } },
    },
    inventoryProducts: [{ ...service, baseCost: 4, salePrice: 18.5, salePriceConIva: 21.28 }],
  });
  assert.match(html, /Instalación de fibra/);
  assert.doesNotMatch(html, /Precio (sin|con) IVA|\$21\.28/);
});
