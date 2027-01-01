import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";

const scalarTypes = new Map([
    ["string", "string"], ["integer", "number"], ["number", "number"], ["boolean", "boolean"],
]);

function scalarType(schema) {
    const type = scalarTypes.get(schema?.type);
    assert.ok(type, "The browser contract check requires a scalar OpenAPI field");
    return type;
}

function recordType(fields, required = []) {
    const members = Object.entries(fields).map(([name, schema]) =>
        `${JSON.stringify(name)}${required.includes(name) ? "" : "?"}: ${scalarType(schema)};`);
    return `{ ${members.join(" ")} }`;
}

export async function checkWebContract(contract) {
    const endpoint = Object.entries(contract.paths).find(([, path]) => path.post?.operationId === "redeemBrowserTicket");
    assert.ok(endpoint, "The contract must describe browser ticket redemption");
    const [url, session] = endpoint;
    const headers = session.parameters.filter(parameter => parameter.in === "header");
    const proofHeaders = recordType(
        Object.fromEntries(headers.map(({ name, schema }) => [name, schema])),
        headers.filter(parameter => parameter.required).map(({ name }) => name),
    );
    const ticketBody = session.post.requestBody.content["application/json"].schema;
    const ticket = recordType(ticketBody.properties, ticketBody.required);
    const successCodes = [session.get, session.post, session.delete].map(operation =>
        Object.keys(operation.responses).filter(code => /^2[0-9]{2}$/.test(code)));
    const sessionSuccess = successCodes[0].filter(code => successCodes.every(codes => codes.includes(code))).join(" | ");
    assert.ok(sessionSuccess, "Browser session operations must share a success status");

    const source = `
import type { BrowserSessionWire, NagareApi, connectBrowserSession, disconnectBrowserSession } from "/app/web-client/api";
import type { Card } from "/app/web-client/types";

type Expected = {
    path: ${JSON.stringify(url)};
    proofHeaders: ${proofHeaders};
    ticketBody: ${ticket};
    successStatus: ${sessionSuccess};
};
type Proof = Expected["proofHeaders"][keyof Expected["proofHeaders"]];
type Assert<T extends true> = T;
type Equal<A, B> = [A] extends [B] ? [B] extends [A] ? true : false : false;
type BrowserSessionMatches = Assert<Equal<BrowserSessionWire, Expected>>;
type RedeemArgumentsMatch = Assert<Equal<Parameters<typeof connectBrowserSession>, [Proof, Expected["ticketBody"]["ticket"]?]>>;
type RevokeArgumentMatches = Assert<Equal<Parameters<typeof disconnectBrowserSession>, [Proof]>>;
type CardIdMatches = Assert<Equal<Card["id"], ${scalarType(contract.components.schemas.CardId)}>>;
type GetCardIdMatches = Assert<Equal<Parameters<NagareApi["getCard"]>[1], ${scalarType(contract.components.parameters.Card.schema)}>>;
`;

    const directory = await mkdtemp(join(tmpdir(), "nagare-web-contract-"));
    try {
        const probe = join(directory, "contract.ts");
        await writeFile(probe, source);
        const program = ts.createProgram([probe], {
            module: ts.ModuleKind.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            target: ts.ScriptTarget.ES2022,
            lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
            types: [],
            strict: true,
            noEmit: true,
        });
        const diagnostics = ts.getPreEmitDiagnostics(program);
        assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
            getCurrentDirectory: () => directory,
            getCanonicalFileName: name => name,
            getNewLine: () => "\n",
        }));
    } finally {
        await rm(directory, { force: true, recursive: true });
    }
}
