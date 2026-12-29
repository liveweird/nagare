import { createConnection } from "node:net";

const socket = createConnection("/run/nagare/local-session.sock");
socket.setEncoding("utf8");
socket.setTimeout(3000, () => socket.destroy(new Error("Timed out waiting for the local gateway")));

try {
    let response = "";
    for await (const chunk of socket) {
        response += chunk;
        if (response.length > 65) throw new Error("Invalid ticket response");
    }
    if (!/^[0-9a-f]{64}\n$/.test(response)) throw new Error("Invalid ticket response");
    process.stdout.write(response);
} catch {
    process.stderr.write("Could not get a local sign-in ticket from the gateway. Run make up and try again.\n");
    process.exitCode = 1;
}
