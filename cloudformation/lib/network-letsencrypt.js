import cf from '@openaddresses/cloudfriend';

const hostedDomain = cf.join([cf.ref('SubdomainPrefix'), '.', cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-hosted-zone-name']))]);
const hostedZoneId = cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-hosted-zone-id']));

export default {
    Parameters: {
        HostedEmail: {
            Description: 'Email address of the Let\'s Encrypt account',
            Type: 'String'
        },
        LetsencryptProdCert: {
            Description: 'Issue Let\'s Encrypt Production Certificate?',
            Type: 'String',
            AllowedValues: ['true', 'false'],
            Default: 'false'
        }
    },
    Resources: {
        LetsEncryptCertSecret: {
            Type: 'AWS::SecretsManager::Secret',
            Properties: {
                Description: cf.join([cf.stackName, ' Let\'s Encrypt Private Key & Certificate Chain (PEM)']),
                Name: cf.join([cf.stackName, '/letsencrypt/cert']),
                KmsKeyId: cf.ref('KMS')
            }
        },
        LetsEncryptAccountSecret: {
            Type: 'AWS::SecretsManager::Secret',
            Properties: {
                Description: cf.join([cf.stackName, ' Let\'s Encrypt Account Key (PEM)']),
                Name: cf.join([cf.stackName, '/letsencrypt/account']),
                KmsKeyId: cf.ref('KMS')
            }
        },
        LetsEncryptLogs: {
            Type: 'AWS::Logs::LogGroup',
            Properties: {
                LogGroupName: cf.join(['/aws/lambda/', cf.stackName, '-letsencrypt']),
                RetentionInDays: 30
            }
        },
        LetsEncryptRole: {
            Type: 'AWS::IAM::Role',
            Properties: {
                AssumeRolePolicyDocument: {
                    Version: '2012-10-17',
                    Statement: [{
                        Effect: 'Allow',
                        Principal: {
                            Service: 'lambda.amazonaws.com'
                        },
                        Action: 'sts:AssumeRole'
                    }]
                },
                Policies: [{
                    PolicyName: cf.join('-', [cf.stackName, 'letsencrypt']),
                    PolicyDocument: {
                        Version: '2012-10-17',
                        Statement: [{
                            Effect: 'Allow',
                            Action: [
                                'logs:CreateLogStream',
                                'logs:PutLogEvents'
                            ],
                            Resource: cf.join(['arn:', cf.partition, ':logs:', cf.region, ':', cf.accountId, ':log-group:/aws/lambda/', cf.stackName, '-letsencrypt:*'])
                        },{
                            Effect: 'Allow',
                            Action: 'route53:ChangeResourceRecordSets',
                            Resource: cf.join(['arn:', cf.partition, ':route53:::hostedzone/', hostedZoneId]),
                            Condition: {
                                'ForAllValues:StringEquals': {
                                    'route53:ChangeResourceRecordSetsNormalizedRecordNames': [cf.join(['_acme-challenge.', hostedDomain])],
                                    'route53:ChangeResourceRecordSetsRecordTypes': ['TXT']
                                },
                                Null: {
                                    'route53:ChangeResourceRecordSetsNormalizedRecordNames': 'false',
                                    'route53:ChangeResourceRecordSetsRecordTypes': 'false'
                                }
                            }
                        },{
                            Effect: 'Allow',
                            Action: 'route53:GetChange',
                            Resource: cf.join(['arn:', cf.partition, ':route53:::change/*'])
                        },{
                            Effect: 'Allow',
                            Action: [
                                'secretsmanager:GetSecretValue',
                                'secretsmanager:PutSecretValue'
                            ],
                            Resource: [
                                cf.ref('LetsEncryptCertSecret'),
                                cf.ref('LetsEncryptAccountSecret')
                            ]
                        },{
                            Effect: 'Allow',
                            Action: [
                                'kms:Decrypt',
                                'kms:GenerateDataKey'
                            ],
                            Resource: cf.getAtt('KMS', 'Arn'),
                            Condition: {
                                StringEquals: {
                                    'kms:ViaService': cf.join(['secretsmanager.', cf.region, '.amazonaws.com']),
                                    'kms:EncryptionContext:SecretARN': [
                                        cf.ref('LetsEncryptCertSecret'),
                                        cf.ref('LetsEncryptAccountSecret')
                                    ]
                                }
                            }
                        },{
                            Effect: 'Allow',
                            Action: 'ecs:UpdateService',
                            Resource: cf.join(['arn:', cf.partition, ':ecs:', cf.region, ':', cf.accountId, ':service/tak-vpc-', cf.ref('Environment'), '/tak-server-', cf.ref('Environment')])
                        }]
                    }
                }]
            }
        },
        LetsEncryptFunction: {
            Type: 'AWS::Lambda::Function',
            DependsOn: ['LetsEncryptLogs'],
            Properties: {
                FunctionName: cf.join([cf.stackName, '-letsencrypt']),
                Description: 'Issue and renew the TAK Server Let\'s Encrypt certificate',
                PackageType: 'Image',
                Architectures: ['arm64'],
                MemorySize: 512,
                Timeout: 600,
                Role: cf.getAtt('LetsEncryptRole', 'Arn'),
                Code: {
                    ImageUri: cf.join([cf.accountId, '.dkr.ecr.', cf.region, '.amazonaws.com/tak-vpc-', cf.ref('Environment'), '-takserver:letsencrypt-', cf.ref('GitSha')])
                },
                Environment: {
                    Variables: {
                        HostedDomain: hostedDomain,
                        HostedZoneId: hostedZoneId,
                        HostedEmail: cf.ref('HostedEmail'),
                        LetsencryptProdCert: cf.ref('LetsencryptProdCert'),
                        CertSecret: cf.ref('LetsEncryptCertSecret'),
                        AccountSecret: cf.ref('LetsEncryptAccountSecret'),
                        ECS_Cluster_Name: cf.join(['tak-vpc-', cf.ref('Environment')]),
                        ECS_Service_Name: cf.join(['tak-server-', cf.ref('Environment')])
                    }
                }
            }
        },
        LetsEncryptSchedule: {
            Type: 'AWS::Events::Rule',
            Properties: {
                Description: cf.join([cf.stackName, ' Let\'s Encrypt renewal check']),
                ScheduleExpression: 'rate(1 day)',
                State: 'ENABLED',
                Targets: [{
                    Id: 'letsencrypt',
                    Arn: cf.getAtt('LetsEncryptFunction', 'Arn')
                }]
            }
        },
        LetsEncryptSchedulePermission: {
            Type: 'AWS::Lambda::Permission',
            Properties: {
                FunctionName: cf.ref('LetsEncryptFunction'),
                Action: 'lambda:InvokeFunction',
                Principal: 'events.amazonaws.com',
                SourceArn: cf.getAtt('LetsEncryptSchedule', 'Arn')
            }
        },
        LetsEncryptInitial: {
            Type: 'Custom::LetsEncrypt',
            Properties: {
                ServiceToken: cf.getAtt('LetsEncryptFunction', 'Arn'),
                ServiceTimeout: 660,
                HostedDomain: hostedDomain,
                LetsencryptProdCert: cf.ref('LetsencryptProdCert')
            }
        }
    }
};
