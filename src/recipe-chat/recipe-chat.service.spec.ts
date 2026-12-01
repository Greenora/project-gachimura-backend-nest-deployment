import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecipeChatService } from './recipe-chat.service';

interface GeminiInlineDataRequest {
  contents: Array<{
    parts: Array<{
      inlineData?: {
        mimeType: string;
        data: string;
      };
    }>;
  }>;
}

describe('RecipeChatService', () => {
  const validPngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  let service: RecipeChatService;
  let fetchMock: jest.Mock<Promise<Partial<Response>>, [string, RequestInit?]>;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);

    const configService = {
      get: jest.fn((key: string) =>
        key === 'GEMINI_API_KEY' ? 'test-gemini-api-key-1234' : undefined,
      ),
    } as unknown as ConfigService;

    service = new RecipeChatService(configService);
    jest
      .spyOn(
        service as unknown as { sleep: (ms: number) => Promise<void> },
        'sleep',
      )
      .mockResolvedValue(undefined);

    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects truncated or malformed base64 with 400 before calling Gemini', async () => {
    await expect(
      service.scanIngredients({
        image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg...',
        lang: 'korean',
      }),
    ).rejects.toMatchObject({
      status: HttpStatus.BAD_REQUEST,
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('strips whitespace/newlines from multiline Data URL and returns detected ingredients', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: '```json\n{"ingredients": ["토마토", "달걀"]}\n```',
                  },
                ],
              },
            },
          ],
        }),
    });

    const multilineDataUrl = `data:image/png;base64,${validPngBase64.slice(0, 20)}\n${validPngBase64.slice(20)}`;
    const result = await service.scanIngredients({
      image: multilineDataUrl,
      lang: 'korean',
    });

    expect(result).toEqual({ ingredients: ['토마토', '달걀'] });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const requestInit = fetchMock.mock.calls[0]?.[1];
    const rawBody =
      typeof requestInit?.body === 'string' ? requestInit.body : '{}';
    const sentBody = JSON.parse(rawBody) as GeminiInlineDataRequest;
    expect(sentBody.contents[0].parts[1].inlineData).toEqual({
      mimeType: 'image/png',
      data: validPngBase64,
    });
  });

  it('does not retry on HTTP 400 INVALID_ARGUMENT from Gemini and preserves status 400', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      text: () =>
        Promise.resolve('{"error":{"code":400,"message":"INVALID_ARGUMENT"}}'),
    });

    let caughtError: HttpException | undefined;
    try {
      await service.scanIngredients({
        image: `data:image/png;base64,${validPngBase64}`,
        lang: 'korean',
      });
    } catch (error) {
      caughtError = error as HttpException;
    }

    expect(caughtError).toBeInstanceOf(HttpException);
    expect(caughtError?.getStatus()).toBe(HttpStatus.BAD_REQUEST);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries on HTTP 503 and succeeds when subsequent attempt returns 200', async () => {
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: () =>
          Promise.resolve('{"error":{"code":503,"status":"UNAVAILABLE"}}'),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            candidates: [
              {
                content: {
                  parts: [{ text: '{"ingredients": ["대파"]}' }],
                },
              },
            ],
          }),
      });

    const result = await service.scanIngredients({
      image: `data:image/png;base64,${validPngBase64}`,
      lang: 'korean',
    });

    expect(result).toEqual({ ingredients: ['대파'] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
