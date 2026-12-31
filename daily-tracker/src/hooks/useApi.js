// src/hooks/useApi.js
import { useCallback } from "react";
import { API_URL } from "../apiConfig";

export class ApiError extends Error {
    constructor(status, message, code) {
        super(message || `HTTP ${status}`);
        this.name = "ApiError";
        this.status = status;
        if (typeof code === "string") this.code = code;
    }
}

async function readJson(res) {
    if (!res.ok) {
        const contentType = res.headers?.get("content-type") || "";
        let message = "";
        let code;
        if (contentType.includes("application/json")) {
            try {
                const body = await res.json();
                if (typeof body?.error === "string") message = body.error;
                if (typeof body?.code === "string") code = body.code;
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
        throw new ApiError(res.status, message, code);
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
        async (path, bodyOrHeaders = {}, extraHeaders = {}) => {
            const isHeaderObject = Object.keys(bodyOrHeaders).some((key) =>
                key.toLowerCase().startsWith("if-") ||
                key.toLowerCase() === "x-csrf-token" ||
                key.toLowerCase() === "authorization"
            );
            const body = isHeaderObject ? undefined : bodyOrHeaders;
            const headers = isHeaderObject ? bodyOrHeaders : extraHeaders;
            const res = await fetch(withApi(path), {
                method: "DELETE",
                credentials: "include",
                headers: {
                    "Content-Type": "application/json",
                    ...authHeaders(),
                    ...headers,
                },
                ...(body && Object.keys(body).length ? { body: JSON.stringify(body) } : {}),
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

    const patchJson = useCallback(
        async (path, body, extraHeaders = {}) => {
            const res = await fetch(withApi(path), {
                method: "PATCH",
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

    return { withApi, getJson, postJson, putJson, patchJson, deleteJson };
}
