jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../../gtpp/http-gtpp-event.publisher', () => ({ WS_EMIT_URL: 'http://ws/emit-event' }));
const axios = require('axios');
const { HttpAuditEventPublisher } = require('../http-audit-event.publisher');

describe('HttpAuditEventPublisher', () => {
    beforeEach(() => jest.clearAllMocks());

    test('sempre com destinatário: aviso para um, atualização para a lista', async () => {
        axios.post.mockResolvedValue({});
        const publisher = new HttpAuditEventPublisher();
        await publisher.notify(20, { id: 1, audit_id: 15 });
        await publisher.update([10, 20], { audit_id: 15 });
        expect(axios.post).toHaveBeenCalledWith('http://ws/emit-event',
            { event: 'gapp-audit:notification', payload: { id: 1, audit_id: 15 }, options: { toUserId: 20 } }, { timeout: 3000 });
        expect(axios.post).toHaveBeenCalledWith('http://ws/emit-event',
            { event: 'gapp-audit:update', payload: { audit_id: 15 }, options: { toUserIds: [10, 20] } }, { timeout: 3000 });
    });

    test('lista vazia não chama (o eventBus faria broadcast) e falha do WebSocket não lança', async () => {
        const publisher = new HttpAuditEventPublisher();
        await publisher.update([], { audit_id: 15 });
        expect(axios.post).not.toHaveBeenCalled();
        axios.post.mockRejectedValue(new Error('down'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await expect(publisher.notify(20, { audit_id: 15 })).resolves.toBeUndefined();
    });
});
