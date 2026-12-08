import { type Mock, vi } from "vite-plus/test";

type AnyMock = Mock<(...args: any[]) => any>;

export const BASE_URL = "http://allurereport.org";

export const AxiosMock: {
  defaults: { baseURL: string };
  interceptors: { request: { use: AnyMock } };
  get: AnyMock;
  post: AnyMock;
  postForm: AnyMock;
  patch: AnyMock;
} = {
  defaults: {
    baseURL: BASE_URL,
  },
  interceptors: {
    request: {
      use: vi.fn(),
    },
  },
  get: vi.fn().mockResolvedValue({ data: { closed: false } }),
  post: vi.fn(),
  postForm: vi.fn(),
  patch: vi.fn(),
};

export const AxiosCreateMock: Mock<() => typeof AxiosMock> = vi.fn(() => AxiosMock);
