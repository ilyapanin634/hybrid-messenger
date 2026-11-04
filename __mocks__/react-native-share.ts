// Замена react-native-share: меню «Поделиться» сразу «закрывается».
const Share = {
  open: jest.fn(async (_options: Record<string, unknown>) => ({
    success: true,
    message: '',
  })),
};

export default Share;
