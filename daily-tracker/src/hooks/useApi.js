// src/hooks/useApi.js
import { useCallback } from "react";
import { API_URL } from "../apiConfig";

export class ApiError extends Error {
    constructor(status, message) {
        super(message || `HTTP ${status}`);
        this.name = "ApiError";
        this.status = status;
    }
}

async function readJson(res) {
    if (!res.ok) {
        const contentType = res.headers?.get("content-type") || "";
        let message = "";
        if (contentType.includes("application/json")) {
            try {
                const body = await res.json();
                if (typeof body?.error === "string") message = body.error;
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
        throw new ApiError(res.status, message);
    }
    return res.json();
}

export function useApi(authHeaders) {

    const withApi = useCallback(
        (path) => `${API_URL}${path}`,
        []
    );

    const getJson = useCallback(
        async (path) => {
            const res = await fetch(withApi(path), { headers: authHeaders(), credentials: "include" });
            return readJson(res);
        },
        [withApi, authHeaders]
    );

    const deleteJson = useCallback(
        async (path, extraHeaders = {}) => {
            const res = await fetch(withApi(path), {
                method: "DELETE",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders(),
                    ...extraHeaders,
                }
            });

            return readJson(res);
        },
        [withApi, authHeaders]
    );


    const postJson = useCallback(
        async (path, body, extraHeaders = {}) => {
            const res = await fetch(withApi(path), {
                method: "POST",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders(),
                    ...extraHeaders,
                },
                body: JSON.stringify(body),
            });
            return readJson(res);
        },
        [withApi, authHeaders]
    );

    const putJson = useCallback(
        async (path, body, extraHeaders = {}) => {
            const res = await fetch(withApi(path), {
                method: "PUT",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders(),
                    ...extraHeaders,
                },
                body: JSON.stringify(body),
            });
            return readJson(res);
        },
        [withApi, authHeaders]
    );
    // put/delete analog falls nötig

    return { withApi, getJson, postJson, putJson, deleteJson };
}
